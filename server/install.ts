import { Hono } from 'hono'
import { followJob } from './jobs/registry.ts'
import { randomUUID } from 'node:crypto'
import { homedir } from 'node:os'
import { getCli } from '../shared/clis.ts'
import type { CliInstallJob, CliStatus, CliUpdate } from '../shared/schema.ts'
import { detectClis, invalidateClis } from './detect.ts'
import { invalidateModels } from './models.ts'
import { capture, childEnv, exitReason, runProcess, type ProcessResult } from './exec/process.ts'
import { brewName, forgetNativeCommand, nativeOf, NPM, npmCommandPath, resolveCommand } from './cli/source.ts'
import { getSettings, saveSettings } from './settings.ts'
import { cliSettings } from '../shared/settings.ts'
import { rm } from 'node:fs/promises'
import { t } from '../shared/i18n.ts'
import { npmEnv } from './npm-env.ts'
import { cliInstallContract as C } from '../shared/api-contract/cli-install.ts'
import { installRelease, ReleaseUnreachable, type ReleaseSpec } from './cli/native-release.ts'

const TIMEOUT = 10 * 60_000
const isWin = process.platform === 'win32'

/**
 * 设置里的「安装 / 更新 / 卸载」：用 npm 全局安装或卸载 CLI 的官方包；有官方原生安装方式的 CLI 没装时用它装原生版。
 * 命令和包名都是固定的，不拼接用户输入。npm 的输出实时记下来给页面显示。
 */
/** 版本号里取出 x.y.z，例如「2.1.301 (Claude Code)」「codex-cli 0.163.0」 */
export const semver = (s?: string) =>
  /(\d+)\.(\d+)\.(\d+)/
    .exec(s ?? '')
    ?.slice(1)
    .map(Number)
export const newer = (a?: string, b?: string) => {
  const x = semver(a)
  const y = semver(b)
  if (!x || !y) return false
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i]
  return false
}

type Step = { command: string; args: string[]; text: string }
export type InstallStep = Step & {
  pre?: Step[]
  /** 要下载东西、按面板的代理设置走（npm 和原生安装脚本） */
  proxy?: boolean
  /** 面板自己下载原生版（见 server/cli/native-release.ts）；command / text 是失败时让用户复制去终端跑的官方命令 */
  release?: ReleaseSpec
}

const npmStep = (args: string[]): Step => ({
  command: NPM,
  // npm 默认在下载完之前什么都不输出，http 级别的日志能让页面看到它在下载
  // --foreground-scripts：npm 默认把包自己的安装脚本（postinstall）输出藏起来，脚本失败但退出码是 0 时
  // （例如 Claude Code 没找到本平台的原生包、只留下占位的 claude.exe）页面上一点线索都没有
  args: [...args, '--no-fund', '--no-audit', '--loglevel=http', '--foreground-scripts'],
  text: `npm ${args.join(' ')}`,
})

/**
 * 按安装方式决定执行什么：没装时有官方原生安装方式的用它（Claude Code），其余用 npm 安装；
 * 已经装了就用它原来的方式更新或卸载
 */
export function installPlan(job: CliInstallJob, pkg: string, before?: CliStatus): InstallStep | 'native-remove' {
  const npm = npmStep
  const install = job.action === 'install'
  // 包改过名（例如 Pi 从 @mariozechner 搬到 @earendil-works）：两个包提供同一个命令，
  // 装新包前先卸掉旧的，否则 npm 会报 EEXIST
  const pre = install
    ? (getCli(job.cli)?.npmRenameFrom ?? []).filter((n) => n && n !== pkg).map((n) => npm(['uninstall', '-g', n]))
    : []
  const withPre = <T extends { command: string; args: string[]; text: string }>(step: T) =>
    pre.length ? { ...step, pre } : step
  // 有官方原生安装方式的（Claude Code）：没装时默认装原生版（用户 2026-11-29），不走 npm
  const native = getCli(job.cli)?.native
  if (!before?.installed && install && native) {
    const [command, ...args] = isWin ? native.install.windows : native.install.unix
    return {
      command,
      args,
      text: [command, ...args.map((a) => (/\s/.test(a) ? `"${a}"` : a))].join(' '),
      proxy: true,
      ...(native.release ? { release: native.release } : {}),
    }
  }
  if (!before?.installed) return withPre(npm(install ? ['install', '-g', `${pkg}@latest`] : ['uninstall', '-g', pkg]))
  if (before.source === 'native' && before.path)
    return install
      ? {
          command: before.path,
          args: native?.update ?? ['update'],
          text: `${before.command} ${(native?.update ?? ['update']).join(' ')}`,
        }
      : 'native-remove'
  if (before.source === 'brew') {
    const name = brewName(job.cli)
    const args = [install ? 'upgrade' : 'uninstall', ...name]
    return { command: 'brew', args, text: `brew ${args.join(' ')}` }
  }
  return withPre(npm(install ? ['install', '-g', `${pkg}@latest`] : ['uninstall', '-g', pkg]))
}

interface ExecCtx {
  job: CliInstallJob
  pkg: string
  signal: AbortSignal
  append: (text: string) => void
}

/**
 * 执行一种安装方式，输出实时记进 job.log；有 release 的先由面板自己下载原生版，
 * 官方地址连不上时在日志里说明原因、改用 npm 安装（返回实际用的那一步，失败时让用户复制它）
 */
async function execStep(first: InstallStep, ctx: ExecCtx): Promise<{ how: InstallStep; r: ProcessResult }> {
  const { job, signal, append } = ctx
  let how = first
  job.command = how.text
  // npm 不认系统代理和面板设置里的代理，要显式交给它（见 server/npm-env.ts）；brew、claude update 不走这里
  const usesNpm = how.command === NPM || (how.pre?.length ?? 0) > 0 || !!how.proxy
  const net = usesNpm ? await npmEnv() : { env: childEnv([]) }
  if (net.note) append(`# ${net.note}\n`)
  const line = (l: string) => append(l + '\n')
  if (how.release) {
    try {
      const r = await installRelease(how.release, {
        signal,
        env: net.env,
        log: line,
        raw: append,
        progress: (p) => (job.progress = p),
        timeoutMs: TIMEOUT,
      })
      return { how, r }
    } catch (e) {
      if (!(e instanceof ReleaseUnreachable) || signal.aborted) throw e
      line(t('官方下载地址连不上：{error}', { error: e.message }))
      line(t('改用 npm 安装（npm 按面板的代理和 npm 镜像设置下载）'))
      how = npmStep(['install', '-g', `${ctx.pkg}@latest`])
      job.command = how.text
    }
  }
  job.progress = { phase: how.text }
  // 先卸掉改名前的旧包；卸不掉也不拦着，npm 装新包时会再报具体原因
  for (const step of how.pre ?? []) {
    line(`$ ${step.text}`)
    await runProcess({
      command: step.command,
      args: step.args,
      cwd: homedir(),
      env: net.env,
      signal,
      timeoutMs: TIMEOUT,
      onLine: line,
      onStderr: append,
    })
  }
  if (how !== first || how.pre?.length) line(`$ ${how.text}`)
  const r = await runProcess({
    command: how.command,
    args: how.args,
    cwd: homedir(),
    env: net.env,
    signal,
    timeoutMs: TIMEOUT,
    onLine: line,
    onStderr: append,
  })
  return { how, r }
}

export function installApi() {
  const jobs = new Map<string, CliInstallJob>()
  /** 进行中的操作的取消开关（运行时） */
  const aborts = new Map<string, AbortController>()
  // npm 上的最新版本，缓存 30 分钟；装完、点「重新检测」时重新查
  const latest = new Map<string, { at: number; version?: string; error?: string }>()
  const routes = new Hono()

  const hint = (job: CliInstallJob, log: string) => {
    if (/EACCES|permission denied|EPERM/i.test(log))
      return isWin
        ? t('没有权限写入安装目录。请用管理员身份打开终端运行下面的命令。')
        : t(
            '没有权限写入 npm 的全局目录。可以在终端里用 sudo 运行下面的命令，或者把 npm 的全局目录改到自己的用户目录下。',
          )
    if (/ENOTFOUND|ETIMEDOUT|ECONNRESET|EAI_AGAIN|network/i.test(log))
      return t(
        '连不上 npm 仓库，请检查网络，或在「设置 · 网络与代理」里填写代理（也可以在终端里设置 npm 镜像）后重试。',
      )
    return job.action === 'install' ? t('安装失败，详细信息见下面的输出。') : t('卸载失败，详细信息见下面的输出。')
  }

  async function run(job: CliInstallJob, pkg: string, signal: AbortSignal) {
    const append = (t: string) => {
      job.log = (job.log + t).slice(-12000)
    }
    const before = (await detectClis(true)).find((c) => c.id === job.cli)
    job.update = job.action === 'install' && !!before?.installed
    let how = installPlan(job, pkg, before)
    let r: { spawnError?: string; killed?: string | null; code: number | null }
    if (how === 'native-remove') {
      // 官方安装脚本装的原生版：删掉命令和版本文件（登录信息和 ~/.claude 里的配置不动）
      const n = nativeOf(getCli(job.cli))!
      job.command = isWin
        ? t('del "{bin}" 并删除 "{data}"', { bin: n.bin, data: n.data })
        : `rm -f ${n.bin} && rm -rf ${n.data}`
      try {
        await rm(n.bin, { force: true })
        if (n.data) await rm(n.data, { recursive: true, force: true })
        append(t('已删除') + '\n')
        r = { code: 0 }
      } catch (e) {
        append(`${(e as Error).message}\n`)
        r = { code: 1 }
      }
    } else {
      const ran = await execStep(how, { job, pkg, signal, append })
      how = ran.how
      r = ran.r
    }
    forgetNativeCommand()
    invalidateClis()
    invalidateModels(job.cli)
    latest.delete(job.cli)
    let status = (await detectClis(true)).find((c) => c.id === job.cli)
    // npm 装好了新版本，但 PATH 里先找到的是别处装的旧版本：改用 npm 里的这个，否则更新了等于没更新
    if (
      job.action === 'install' &&
      how !== 'native-remove' &&
      how.command === NPM &&
      r.code === 0 &&
      status?.installed &&
      status.source !== 'npm'
    ) {
      const npmPath = await npmCommandPath(status.command)
      const v = npmPath ? await capture(npmPath, ['--version'], homedir(), childEnv([]), 10_000) : undefined
      if (npmPath && v?.code === 0 && newer(v.stdout, status.version)) {
        const settings = await getSettings()
        const cs = cliSettings(settings, job.cli)
        await saveSettings({ ...settings, clis: { ...settings.clis, [job.cli]: { ...cs, command: npmPath } } })
        job.note = t('PATH 里先找到的是 {path}（{version}），已改用 npm 安装的 {npm}。', {
          path: status.path ?? status.command,
          version: semver(status.version)?.join('.') ?? t('旧版本'),
          npm: npmPath,
        })
        invalidateClis()
        status = (await detectClis(true)).find((c) => c.id === job.cli)
      }
    }
    job.cliStatus = status
    if (signal.aborted || r.killed === 'stopped') {
      job.status = 'failed'
      job.canceled = true
      job.error = t('已取消。')
    } else if (r.spawnError) {
      job.status = 'failed'
      job.error =
        how !== 'native-remove' && how.command === 'brew'
          ? t('没有找到 brew。')
          : how !== 'native-remove' && how.command !== NPM
            ? t('没有找到 {command}，没法运行安装命令。可以把下面的命令复制到终端里运行。', { command: how.command })
            : t('没有找到 npm。请先安装 Node.js（https://nodejs.org），它自带 npm。')
    } else if (r.killed === 'timeout') {
      job.status = 'failed'
      job.error = t('超过 10 分钟还没有完成，已停止。可以复制下面的命令到终端里运行。')
    } else if (r.code !== 0 && how !== 'native-remove' && how.release) {
      job.status = 'failed'
      job.error = t('下载好了，但运行安装没有成功（{reason}），详细信息见下面的输出。', { reason: exitReason(r) })
    } else if (r.code !== 0) {
      job.status = 'failed'
      job.error = hint(job, job.log)
    } else if (job.action === 'uninstall' && status?.installed) {
      job.status = 'failed'
      job.error = t(
        '已经执行了卸载，但还能找到 {path}。它不是 npm 、Homebrew 或官方安装脚本装的，请手动删除这个文件，或用安装它的方式卸载。',
        { path: status.path ?? status.command },
      )
    } else if (job.action === 'install' && !status?.installed && status?.error && resolveCommand(status.command)) {
      // 命令找到了、一运行就报错：不是 PATH 的问题，是装下去的文件本身不能用
      job.status = 'failed'
      job.error = t(
        '安装命令执行完了，但运行时报错：{error}。多半是安装没有完整完成：这个 Agent 还在别处运行（终端或面板里的对话）时，Windows 上它的文件被占用替换不了。请先关掉它再点「安装」，或查看下面输出里安装脚本的报错。',
        { error: status.error },
      )
    } else if (job.action === 'install' && !status?.installed) {
      job.status = 'failed'
      job.error = t(
        '安装完成，但还找不到「{command}」。可能需要重新打开终端或重启本服务让 PATH 生效，或者在下面填写可执行文件的完整路径。',
        { command: status?.command ?? pkg },
      )
    } else if (
      job.action === 'install' &&
      before?.installed &&
      semver(status?.version)?.join('.') === semver(before.version)?.join('.') &&
      !job.note
    ) {
      // 更新命令成功了，版本却没变：多半是 PATH 里还有另一个旧的
      const now = await capture(NPM, ['view', pkg, 'version'], homedir(), (await npmEnv()).env, 20_000)
      const v = now.stdout.trim().split('\n').at(-1)?.trim()
      if (v && newer(v, status?.version)) {
        job.status = 'failed'
        job.error = t(
          '更新命令执行完了，但运行的 {path} 还是 {version}。可能还有另一份旧的装在别处，请在下面的「可执行文件」里填新版本的完整路径。',
          { path: status?.path ?? status?.command ?? '', version: semver(status?.version)?.join('.') ?? '' },
        )
      } else job.status = 'done'
    } else job.status = 'done'
  }

  routes.post('/:id/:action{install|uninstall}', (c) => {
    const def = getCli(c.req.param('id'))
    if (!def) return c.json({ error: t('未知的 Agent') }, 404)
    const action = c.req.param('action') as CliInstallJob['action']
    // 不同的 Agent 可以同时装、同时更新：npm 全局安装各写各的包目录，缓存也支持并发。
    // 只有同一个 Agent 不能叠两次（两个 npm 改同一个目录会互相打架），这时把正在进行的那次还给页面接着看
    const same = [...jobs.values()].find((j) => j.cli === def.id && j.status === 'running')
    if (same) return c.json(same, 202)
    const job: CliInstallJob = {
      id: randomUUID(),
      cli: def.id,
      action,
      status: 'running',
      // 实际的命令在开始执行时按安装方式确定
      command: action === 'install' ? `npm install -g ${def.npmPackage}@latest` : `npm uninstall -g ${def.npmPackage}`,
      log: '',
      startedAt: Date.now(),
    }
    // 页面只用每个 CLI 最近一次的记录，这个 CLI 以前结束的记录可以丢掉，免得一直攒在内存里
    for (const [id, j] of jobs) if (j.cli === def.id && j.status !== 'running') jobs.delete(id)
    jobs.set(job.id, job)
    const ac = new AbortController()
    aborts.set(job.id, ac)
    const work = run(job, def.npmPackage, ac.signal)
      .catch((e) => {
        job.status = 'failed'
        job.canceled = ac.signal.aborted || undefined
        job.error = ac.signal.aborted ? t('已取消。') : (e as Error).message
      })
      .finally(() => {
        aborts.delete(job.id)
        job.progress = undefined
      })
    // 也登记进面板的后台任务列表（ADR 0075）：装 / 卸 CLI 时侧栏看得到；设置页照旧读这里的记录
    followJob(
      {
        source: 'panel',
        kind: `cli-${action}`,
        title: action === 'install' ? t('安装 {name}', { name: def.name }) : t('卸载 {name}', { name: def.name }),
        cancel: () => ac.abort(),
      },
      work.then(() => {
        if (job.status === 'failed') throw new Error(job.error || t('失败'))
      }),
      () => ({ phase: job.progress?.phase ?? job.command, done: job.progress?.done, total: job.progress?.total }),
    )
    return c.json(job, 202)
  })

  routes.get('/:id/update', async (c) => {
    const def = getCli(c.req.param('id'))
    if (!def) return c.json({ error: t('未知的 Agent') }, 404)
    const status = (await detectClis()).find((x) => x.id === def.id)
    let hit = latest.get(def.id)
    if (!hit || c.req.query('refresh') === '1' || Date.now() - hit.at > 30 * 60_000) {
      const r = await capture(NPM, ['view', def.npmPackage, 'version'], homedir(), (await npmEnv()).env, 20_000)
      const v = r.stdout.trim().split('\n').at(-1)?.trim()
      hit = semver(v)
        ? { at: Date.now(), version: v }
        : { at: Date.now(), error: r.spawnError ?? (r.stderr.trim().split('\n').at(-1) || t('查不到最新版本')) }
      latest.set(def.id, hit)
    }
    const current = semver(status?.version)?.join('.')
    const res: CliUpdate = {
      current,
      latest: hit.version,
      available: !!status?.installed && newer(hit.version, current),
      error: hit.error,
    }
    return c.json(res)
  })

  // 每个 CLI 最近一次操作：页面切走再回来、或刷新后，用它接着显示进度
  routes.get('/jobs', (c) => {
    const latest = new Map<string, CliInstallJob>()
    for (const j of jobs.values()) latest.set(j.cli, j)
    return c.json([...latest.values()])
  })

  // 取消进行中的安装 / 卸载：停掉下载和正在跑的命令（npm、安装脚本）
  routes.post(C.cancel.path.slice('/clis'.length), (c) => {
    const job = jobs.get(c.req.param('jobId') ?? '')
    if (!job) return c.json({ error: t('没有这个操作') }, 404)
    aborts.get(job.id)?.abort()
    return c.json({ ok: true })
  })

  routes.get('/jobs/:jobId', (c) => {
    const job = jobs.get(c.req.param('jobId'))
    return job ? c.json(job) : c.json({ error: t('没有这个操作') }, 404)
  })

  return routes
}
