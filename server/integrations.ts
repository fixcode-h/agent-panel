import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { readFile, rm } from 'node:fs/promises'
import { homedir } from 'node:os'
import path from 'node:path'
import { Hono } from 'hono'
import {
  INTEGRATIONS,
  authState,
  binaryAsset,
  getIntegration,
  logoutArgs,
  type Integration,
  type IntegrationInstallJob,
  type IntegrationLoginJob,
  type IntegrationView,
} from '../shared/integrations.ts'
import { t } from '../shared/i18n.ts'
import { resolveCommand } from './cli/source.ts'
import { findCommand } from './exec/find-command.ts'
import { integrationCredentialsContract as credentialsContract } from '../shared/api-contract/integration-credentials.ts'
import { credentialHints, saveCredentials } from './secrets/integration-credentials.ts'
import { capture, childEnv, runProcess } from './exec/process.ts'
import { promptAnswerer } from './exec/prompt-answer.ts'
import { log } from './log.ts'
import { DATA_DIR } from './store.ts'
import { installCloudflared } from './cloudflared.ts'
import { fetchBinary } from './update/fetch-binary.ts'
import { expandWinVars, refreshWinPath } from './win-path.ts'

/**
 * 外部 CLI 的授权：检测是否装了、是否已经登录，在面板里跑一次浏览器授权或 token 授权。
 * 登录状态由这些 CLI 自己保存（例如 gh 存在自己的配置目录里），面板不保存也不经手凭据。
 * 例外是定义里的备用登录信息（credentials，例如飞书不装 lark-cli 时的 token）：用户自己填的，加密存本机（./secrets/integration-credentials.ts）。
 */

const platform: 'win32' | 'darwin' | 'linux' =
  process.platform === 'win32' ? 'win32' : process.platform === 'darwin' ? 'darwin' : 'linux'

/** 检测结果缓存几秒：设置页轮询时不用每次都起进程 */
const CACHE_MS = 5_000
const cache = new Map<string, { at: number; view: IntegrationView }>() // 模块状态：缓存，丢了重算
const invalidate = (id?: string) => (id ? cache.delete(id) : cache.clear())

/** 输出里出现的 token 一律打码：gh 自己会遮，但别的工具不一定 */
const SECRET = /\b(gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})\b/g
const sanitize = (s: string) => s.replace(SECRET, '***')

const baseEnv = (def: Integration) => childEnv(Object.entries(def.env ?? {}).map(([key, value]) => ({ key, value })))

const quietEnv = (def: Integration) =>
  childEnv(Object.entries({ ...def.env, ...def.quietEnv }).map(([key, value]) => ({ key, value })))

const installHint = (def: Integration) => def.install[platform] ?? Object.values(def.install)[0] ?? ''

/** 面板下载到数据目录里的可执行文件（例如 cloudflared），不在 PATH 里也认 */
const dataBin = (def: Integration) =>
  def.dataBin ? path.join(DATA_DIR, 'bin', process.platform === 'win32' ? `${def.command}.exe` : def.command) : ''

/** Windows 上常见安装目录里的可执行文件：安装包没把目录加进 PATH 时用 */
const winDirFile = (def: Integration) => {
  if (process.platform !== 'win32') return undefined
  for (const d of def.winDirs ?? []) {
    const file = path.join(expandWinVars(d), `${def.command}.exe`)
    if (!file.includes('%') && existsSync(file)) return file
  }
  return undefined
}

/**
 * 面板的 PATH 里没有、但 npm 全局目录 / 常见安装目录里找到的（findCommand，检测时找一次）。
 * 面板常常从托盘启动，PATH 和用户终端里的不一样；npm 装的 lark-cli、vercel 多半在这种目录里
 */
const foundElsewhere = new Map<string, string>() // 模块状态：缓存，丢了下次检测重找

/** 实际用来跑命令的文件：PATH 里找到的优先，再找常见安装目录，最后用数据目录里下载的 */
function commandPath(def: Integration) {
  return (
    resolveCommand(def.command) ??
    winDirFile(def) ??
    foundElsewhere.get(def.id) ??
    (dataBin(def) && existsSync(dataBin(def)) ? dataBin(def) : undefined)
  )
}

/**
 * 把找到工具的目录补进面板进程的 PATH（放最后，不改变已经能找到的命令用哪一个）：
 * Agent 的子进程继承这份环境，授权后提示词里说「aliyun 直接用」，不在 PATH 里的话 Agent 会找不到命令
 */
function addToPath(dir: string) {
  const cur = (process.env.PATH ?? '').split(path.delimiter).filter(Boolean)
  const norm = (d: string) => (process.platform === 'win32' ? d.replace(/[\\/]+$/, '').toLowerCase() : d)
  if (cur.some((d) => norm(d) === norm(dir))) return
  process.env.PATH = [...cur, dir].join(path.delimiter)
}

/** commandPath 找不到时再按 findCommand 找一遍（npm 全局目录、常见安装目录），找到的记下来 */
async function locate(def: Integration) {
  const known = foundElsewhere.get(def.id)
  if (known && !existsSync(known)) foundElsewhere.delete(def.id)
  if (commandPath(def)) return commandPath(def)
  const found = await findCommand(def.command).catch(() => undefined)
  if (found) foundElsewhere.set(def.id, found.path)
  return found?.path
}

/** 当前平台的一键安装方式 */
const setupSteps = (def: Integration) => def.setup?.[platform] ?? []

/** 凭据文件（相对用户目录）的完整路径 */
const credentialFile = (def: Integration) => (def.auth.file ? path.join(homedir(), def.auth.file) : '')

const lines = (s: string, max = 4) =>
  s
    .split('\n')
    .map((x) => x.trim())
    .filter(Boolean)
    .slice(-max)

/** 只跑一次登录检测：登录中轮询时不用每次都读版本 */
async function readAuth(def: Integration) {
  // 凭据就是一个文件时没有可问的命令：文件在即已登录，也没有账号可认
  if (def.auth.file) return { authed: existsSync(credentialFile(def)), account: '', output: '' }
  const s = await capture(commandPath(def) ?? def.command, def.auth.status ?? [], homedir(), quietEnv(def), 15_000)
  const output = sanitize([s.stdout, s.stderr].filter(Boolean).join('\n'))
  // 登录判定和账号正则都在 shared/integrations.ts 的 authState 里，单元测试用固定样例验证同一份逻辑
  return { ...authState(def, s.code, output), output }
}

/** 检测一个工具：装了没有、什么版本、登录没有、登录着哪个账号 */
async function detect(def: Integration): Promise<IntegrationView> {
  const view: IntegrationView = {
    id: def.id,
    name: def.name,
    description: def.description,
    command: def.command,
    docsUrl: def.docsUrl ?? '',
    installHint: installHint(def),
    canInstall: setupSteps(def).length > 0,
    installed: false,
    version: '',
    authed: false,
    account: '',
    browserAuth: def.auth.login.length > 0,
    tokenAuth: !!def.auth.token,
    tokenFields: def.auth.tokenFields ?? [],
    canLogout: !!def.auth.logout?.length || !!def.auth.logoutFile,
    hint: def.auth.hint ?? '',
    detail: '',
    credentials: def.credentials ?? [],
    credentialsNote: def.credentialsNote ?? '',
  }
  const bin = await locate(def)
  if (!bin) return view
  if (!resolveCommand(def.command)) addToPath(path.dirname(bin))
  const v = await capture(bin, def.versionArgs, homedir(), baseEnv(def), 8_000)
  view.installed = !v.spawnError
  view.version = (v.stdout || v.stderr).split('\n')[0]?.trim().slice(0, 160) ?? ''
  if (!view.installed) return view
  const auth = await readAuth(def)
  view.authed = auth.authed
  view.account = auth.account
  // 没登录、或者认不出账号（例如多个登录）时，把检测输出留给用户看
  if (!view.authed || !view.account) view.detail = lines(auth.output).join('\n')
  return view
}

function fallback(def: Integration, error: string): IntegrationView {
  return {
    id: def.id,
    name: def.name,
    description: def.description,
    command: def.command,
    docsUrl: def.docsUrl ?? '',
    installHint: installHint(def),
    canInstall: setupSteps(def).length > 0,
    installed: false,
    version: '',
    authed: false,
    account: '',
    browserAuth: def.auth.login.length > 0,
    tokenAuth: !!def.auth.token,
    tokenFields: def.auth.tokenFields ?? [],
    canLogout: !!def.auth.logout?.length || !!def.auth.logoutFile,
    hint: def.auth.hint ?? '',
    detail: error,
    credentials: def.credentials ?? [],
    credentialsNote: def.credentialsNote ?? '',
  }
}

/** 所有授权工具的状态；refresh 时跳过缓存（刚授权完、刚改过配置） */
export async function listIntegrations(refresh = false): Promise<IntegrationView[]> {
  // 在面板外面装好的工具（winget、安装包）只改了注册表里的 PATH，先补进来再检测
  if (await refreshWinPath(refresh)) invalidate()
  return Promise.all(INTEGRATIONS.map((def) => viewOf(def, refresh)))
}

/** 一个工具的状态，几秒内的检测结果直接用 */
async function viewOf(def: Integration, refresh: boolean) {
  const hit = cache.get(def.id)
  if (!refresh && hit && Date.now() - hit.at < CACHE_MS) return hit.view
  const view = await detect(def).catch((e) => fallback(def, (e as Error).message))
  cache.set(def.id, { at: Date.now(), view })
  return view
}

// ---- 浏览器授权 ----

interface Login extends IntegrationLoginJob {
  abort: AbortController
  write?: (s: string) => void
  cancel: () => void
}
const logins = new Map<string, Login>() // 模块状态：会话，跟着进程或连接一起没
const view = ({ abort, write, cancel, ...rest }: Login): IntegrationLoginJob => rest

const URL_RE = /https?:\/\/[^\s"'<>]+/g
/** 输出里的授权网址：本机回调地址不算 */
const findUrl = (text: string) =>
  (text.match(URL_RE) ?? []).find((u) => !/^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])/.test(u)) ?? ''

const LOGIN_TIMEOUT = 5 * 60_000

async function startLogin(id: string): Promise<IntegrationLoginJob> {
  // 换了账号或退出：面板自己带的令牌也要重新取
  clearIntegrationToken()
  const def = getIntegration(id)
  if (!def) throw new Error(t('没有这个授权工具'))
  const running = logins.get(id)
  if (running?.status === 'running') return view(running)
  const now = await detect(def).catch(() => null)
  if (!now?.installed) throw new Error(t('没有检测到 {name}，先安装再授权', { name: def.name }))
  // 登录前要先做的一步（lark-cli 还没建应用时先 config init --new）：看检测输出决定
  const prepare = def.auth.prepare
  const needPrepare = !!prepare && prepare.when.test((await readAuth(def).catch(() => null))?.output ?? '')

  const job: Login = {
    id: randomUUID(),
    integration: id,
    status: 'running',
    url: '',
    code: '',
    output: '',
    startedAt: Date.now(),
    abort: new AbortController(),
    cancel: () => finish(false, t('已取消')),
  }
  logins.set(id, job)

  let settled = false
  let poll: ReturnType<typeof setInterval>
  const finish = (ok: boolean, error?: string) => {
    if (settled) return
    settled = true
    clearInterval(poll)
    job.status = ok ? 'done' : 'failed'
    if (!ok) job.error = error
    job.abort.abort()
    invalidate(id)
    if (ok) log.info('integrations', '授权完成', { tool: id })
  }

  let pressed = false
  const press = () => {
    if (pressed || !job.write) return
    pressed = true
    job.write('\n')
  }
  const take = (text: string) => {
    job.output = sanitize((job.output + text + '\n').slice(-4000))
    job.url ||= findUrl(job.output)
    job.code ||= def.auth.code ? (job.output.match(def.auth.code)?.[1] ?? '') : ''
    // 有的 CLI 停在「按回车打开浏览器」上，输出在 stderr 且不一定按行，这里主动敲一下
    if (!pressed && (def.auth.ready?.test(job.output) || /Press Enter/i.test(text))) press()
  }
  // 没有 ready 规则的工具也敲一下回车：多数授权命令不读它，多写一个换行不影响。
  // 按提示作答的工具（aliyun configure）不敲：多出来的回车会被下一个问题读走
  const readyTimer = setTimeout(() => !def.auth.prompts && press(), 1_500)
  const answer = def.auth.prompts && promptAnswerer(def.auth.prompts, (line) => job.write?.(line))

  poll = setInterval(async () => {
    const s = await readAuth(def).catch(() => null)
    if (s?.authed) finish(true)
    else if (Date.now() - job.startedAt > LOGIN_TIMEOUT) finish(false, t('超过 5 分钟没有完成授权，已取消'))
  }, 1_200)

  const spawn = (args: string[]) =>
    runProcess({
      command: commandPath(def) ?? def.command,
      args,
      cwd: homedir(),
      env: baseEnv(def),
      signal: job.abort.signal,
      keepStdinOpen: true,
      timeoutMs: LOGIN_TIMEOUT + 10_000,
      onSpawn: (io) => {
        job.write = io.write
      },
      onLine: take,
      ...(answer && { onStdout: answer }),
      onStderr: (s) => take(s.trimEnd()),
    })

  void (async () => {
    if (prepare && needPrepare) {
      const p = await spawn(prepare.args)
      if (settled) return null
      if (p.code !== 0) {
        finish(
          false,
          p.spawnError ||
            [
              t('{name} 登录前的准备没有完成（退出码 {code}）', { name: def.name, code: String(p.code) }),
              ...lines(job.output, 3),
            ]
              .filter(Boolean)
              .join('\n'),
        )
        return null
      }
      // 第二步打印新的网址：清掉上一步的输出和网址（网址是从输出里找的），界面上换成登录用的那个
      job.output = ''
      job.url = ''
      job.code = ''
      pressed = false
    }
    return spawn(def.auth.login)
  })().then(async (r) => {
    clearTimeout(readyTimer)
    if (settled || !r) return
    // 刚写完凭据就退出时，给读取状态留一点时间，别把成功判成失败
    if (r.code === 0) await new Promise((ok) => setTimeout(ok, 600))
    const s = await detect(def).catch(() => null)
    if (s?.authed) return finish(true)
    if (r.spawnError) return finish(false, r.spawnError)
    finish(
      false,
      r.killed === 'stopped'
        ? t('已取消')
        : [t('{name} 没有完成授权（退出码 {code}）', { name: def.name, code: String(r.code) }), ...lines(job.output, 3)]
            .filter(Boolean)
            .join('\n'),
    )
  })
  return view(job)
}

const loginOf = (id: string) => {
  const job = logins.get(id)
  return job ? view(job) : null
}

const cancelLogin = (id: string) => {
  const job = logins.get(id)
  if (job?.status === 'running') job.cancel()
  return { ok: true as const }
}

// ---- 用 token 授权 / 退出 ----

async function loginWithToken(id: string, token: string): Promise<IntegrationView> {
  // 换了账号或退出：面板自己带的令牌也要重新取
  clearIntegrationToken()
  const def = getIntegration(id)
  if (!def) throw new Error(t('没有这个授权工具'))
  if (!def.auth.token) throw new Error(t('{name} 不支持用 Token 授权', { name: def.name }))
  // 要填几项的（AccessKey ID + Secret）按换行分开传来，一项一行
  const parts = def.auth.tokenFields?.length ? token.split('\n').map((x) => x.trim()) : [token.trim()]
  const clean = parts.join('\n')
  if (
    parts.length !== Math.max(1, def.auth.tokenFields?.length ?? 0) ||
    parts.some((x) => !x || x.length > 500 || /\s/.test(x))
  )
    throw new Error(t('Token 不对'))
  const bin = commandPath(def)
  if (!bin) throw new Error(t('没有检测到 {name}，先安装再授权', { name: def.name }))
  const prompts = def.auth.prompts
  let write: (s: string) => void = () => {}
  const r = await runProcess({
    command: bin,
    args: def.auth.token,
    cwd: homedir(),
    env: quietEnv(def),
    timeoutMs: 60_000,
    // token 只从这个进程的 stdin 进去，不进参数、不写日志；一问一读的 CLI 按提示逐项作答
    ...(prompts
      ? {
          keepStdinOpen: true,
          onSpawn: (io: { write: (s: string) => void }) => (write = io.write),
          onStdout: promptAnswerer(prompts, (line) => write(line), parts),
        }
      : { stdin: `${clean}\n` }),
  })
  const now = await detect(def).catch(() => null)
  if (r.code !== 0 || !now?.authed)
    throw new Error(
      [
        t('{name} 没有接受这个 Token（退出码 {code}）', { name: def.name, code: String(r.code) }),
        ...lines(sanitize(r.stderr), 3),
      ]
        .filter(Boolean)
        .join('\n'),
    )
  cache.set(id, { at: Date.now(), view: now })
  return now
}

/** 退出命令要的值：按 logoutVars 从 CLI 自己的 JSON 配置里读，读不到用 fallback */
async function readLogoutVars(def: Integration): Promise<Record<string, string>> {
  const out: Record<string, string> = {}
  for (const [name, v] of Object.entries(def.auth.logoutVars ?? {})) {
    const json = await readFile(path.join(homedir(), v.file), 'utf8')
      .then((s) => JSON.parse(s) as Record<string, unknown>)
      .catch(() => ({}) as Record<string, unknown>)
    const val = json[v.key]
    out[name] = typeof val === 'string' && val ? val : v.fallback
  }
  return out
}

async function logout(id: string): Promise<IntegrationView> {
  // 换了账号或退出：面板自己带的令牌也要重新取
  clearIntegrationToken()
  const def = getIntegration(id)
  if (!def) throw new Error(t('没有这个授权工具'))
  const now = await detect(def).catch(() => null)
  if (!now?.installed) throw new Error(t('没有检测到 {name}，先安装再授权', { name: def.name }))
  // 凭据就是一个文件时直接删掉；有的工具刷了凭据就再也退不掉
  if (def.auth.logoutFile) {
    await rm(credentialFile(def), { force: true })
  } else {
    const args = logoutArgs(def, now.account, await readLogoutVars(def))
    const r = await runProcess({
      command: commandPath(def) ?? def.command,
      args,
      cwd: homedir(),
      env: quietEnv(def),
      timeoutMs: 30_000,
    })
    if (r.code !== 0)
      throw new Error(
        [t('退出登录没有成功（退出码 {code}）', { code: String(r.code) }), ...lines(sanitize(r.stderr), 3)]
          .filter(Boolean)
          .join('\n'),
      )
  }
  const after = await detect(def).catch(() => null)
  if (after?.authed) throw new Error(t('退出登录后仍然是已登录状态'))
  if (!after) throw new Error(t('退出登录后没能读回状态'))
  cache.set(id, { at: Date.now(), view: after })
  return after
}

// ---- 一键安装 ----

const installs = new Map<string, IntegrationInstallJob>() // 模块状态：会话，跟着进程或连接一起没
const INSTALL_TIMEOUT = 15 * 60_000

/** 安装方式的文字：给用户看正在跑什么 */
const stepText = (step: string[] | 'download') => (step === 'download' ? t('下载到数据目录') : step.join(' '))

/** 这一步能不能在本机跑：包管理器找得到才算；下载只要求定义里允许 */
const runnable = (def: Integration, step: string[] | 'download') =>
  step === 'download'
    ? !!def.dataBin && (!def.download || !!binaryAsset(def, process.platform, process.arch))
    : !!resolveCommand(step[0]) && (step[0] !== 'sudo' || !!resolveCommand(step[2]))

/**
 * 没有包管理器时面板自己下：按定义里的官方地址和 SHA256 下到数据目录的 bin/（server/update/fetch-binary.ts），
 * 进度写进安装任务给设置页显示；返回错误信息，成功时为空
 */
async function downloadToDataBin(def: Integration, job: IntegrationInstallJob, take: (s: string) => void) {
  const asset = binaryAsset(def, process.platform, process.arch)
  if (!asset) return t('这个系统没有可以直接下载的 {name}', { name: def.name })
  job.method = t('下载 {command} {version}（核对 SHA256）', {
    command: def.command,
    version: def.download?.version ?? '',
  })
  job.percent = -1
  try {
    await fetchBinary(asset, dataBin(def), {
      onPercent: (n) => (job.percent = n),
      onSource: (label) => take(t('从 {source} 下载', { source: label })),
      signal: AbortSignal.timeout(INSTALL_TIMEOUT),
    })
    addToPath(path.dirname(dataBin(def)))
    log.info('integrations', '已下载到数据目录', { tool: def.id, path: dataBin(def) })
    return ''
  } catch (e) {
    log.error('integrations', '下载失败', e)
    return (e as Error).message
  }
}

async function startInstall(id: string): Promise<IntegrationInstallJob> {
  const def = getIntegration(id)
  if (!def) throw new Error(t('没有这个授权工具'))
  const running = installs.get(id)
  if (running?.status === 'running') return running
  const steps = setupSteps(def).filter((s) => runnable(def, s))
  if (!steps.length)
    throw new Error([t('这台电脑上没有可用的一键安装方式，请手动安装。'), installHint(def)].filter(Boolean).join('\n'))
  const job: IntegrationInstallJob = {
    integration: id,
    status: 'running',
    method: stepText(steps[0]),
    output: '',
    startedAt: Date.now(),
  }
  installs.set(id, job)
  // winget 的进度条用 \r 刷新同一行，只留每行最后的样子
  const take = (text: string) => {
    const clean = text
      .split('\n')
      .map(
        (l) =>
          l
            .split('\r')
            .filter((x) => x.trim())
            .at(-1) ?? '',
      )
      .filter((l) => l.trim() && !/^[\s\-\\|/█▒░]+$/.test(l))
      .join('\n')
    if (clean) job.output = (job.output + clean + '\n').slice(-4000)
  }
  void (async () => {
    const errors: string[] = []
    for (const step of steps) {
      job.method = stepText(step)
      take(`> ${job.method}`)
      log.info('integrations', '开始安装', { tool: id, method: job.method })
      if (step === 'download') {
        const error = def.download ? await downloadToDataBin(def, job, take) : await installCloudflared()
        if (error) errors.push(error)
        job.percent = undefined
      } else {
        const r = await runProcess({
          command: resolveCommand(step[0]) ?? step[0],
          args: step.slice(1),
          cwd: homedir(),
          env: quietEnv(def),
          timeoutMs: INSTALL_TIMEOUT,
          onLine: take,
          onStderr: take,
        })
        // 退出码不为 0 也可能已经装上了（例如 winget 报「已经安装」），以检测结果为准
        if (r.code !== 0)
          errors.push(r.spawnError || t('{method} 退出码 {code}', { method: job.method, code: String(r.code) }))
      }
      await refreshWinPath(true)
      invalidate(id)
      const now = await detect(def).catch(() => null)
      if (now?.installed) {
        job.status = 'done'
        cache.set(id, { at: Date.now(), view: now })
        log.info('integrations', '安装完成', { tool: id, version: now.version })
        return
      }
    }
    job.status = 'failed'
    job.error = [t('{name} 没有装上', { name: def.name }), ...errors].join('\n')
    log.warn('integrations', '安装失败', { tool: id, error: job.error })
  })().catch((e) => {
    job.status = 'failed'
    job.error = (e as Error).message
  })
  return job
}

/** 设置里的「授权」 */
export function integrationsApi() {
  const guard = (fn: (c: any) => Promise<Response>) => async (c: any) => {
    try {
      return await fn(c)
    } catch (e) {
      return c.json({ error: (e as Error).message }, 400)
    }
  }
  return new Hono()
    .get(
      '/',
      guard(async (c) => c.json(await listIntegrations(c.req.query('refresh') === '1'))),
    )
    .post(
      '/:id/login',
      guard(async (c) => c.json(await startLogin(c.req.param('id')))),
    )
    .get(
      '/:id/login',
      guard(async (c) => c.json(loginOf(c.req.param('id')))),
    )
    .post(
      '/:id/login/token',
      guard(async (c) => {
        const { token } = (await c.req.json().catch(() => ({}))) as { token?: string }
        return c.json(await loginWithToken(c.req.param('id'), String(token ?? '')))
      }),
    )
    .delete(
      '/:id/login',
      guard(async (c) => c.json(cancelLogin(c.req.param('id')))),
    )
    .post(
      '/:id/install',
      guard(async (c) => c.json(await startInstall(c.req.param('id')))),
    )
    .get(
      '/:id/install',
      guard(async (c) => c.json(installs.get(c.req.param('id')) ?? null)),
    )
    .post(
      '/:id/logout',
      guard(async (c) => c.json(await logout(c.req.param('id')))),
    )
    .get(
      '/:id/credentials',
      guard(async (c) => c.json(await credentialHints(c.req.param('id')))),
    )
    .put(
      '/:id/credentials',
      guard(async (c) => {
        const patch = credentialsContract.save.body.safeParse(await c.req.json().catch(() => null))
        if (!patch.success) throw new Error(t('登录信息的格式不对'))
        return c.json(await saveCredentials(c.req.param('id'), patch.data))
      }),
    )
}

/**
 * 给插件看的一个授权工具的状态（PluginServerContext.integrations.get，插件接口 19）：
 * 装没装、登没登录、账号、实际跑的那个文件。没有这个工具时返回 undefined
 */
export async function integrationState(id: string, refresh = false) {
  const def = getIntegration(id)
  if (!def) return undefined
  if (refresh && (await refreshWinPath(true))) invalidate()
  const v = await viewOf(def, refresh)
  return {
    installed: v.installed,
    authed: v.authed,
    account: v.account,
    version: v.version,
    path: v.installed ? (commandPath(def) ?? '') : '',
  }
}

/**
 * 面板自己用一个已授权的 CLI 跑一条命令（例如远程桌面小工具用 aliyun 列服务器）：没装或没登录时返回 undefined。
 * 环境变量按定义里的 env + quietEnv（关掉交互提示），工作目录是用户目录
 */
export async function runIntegration(id: string, args: string[], timeoutMs = 30_000) {
  const def = getIntegration(id)
  const state = await integrationState(id)
  if (!def || !state?.authed || !state.path) return undefined
  return capture(state.path, args, homedir(), quietEnv(def), timeoutMs)
}

/** 令牌缓存：每次请求都起一个 gh 进程太慢；拿不到时短一点再试（用户可能刚授权） */
const tokenCache = new Map<string, { at: number; token: string; account: string }>() // 模块状态：缓存，丢了重读
const TOKEN_TTL = 10 * 60_000
const TOKEN_MISS_TTL = 60_000

/**
 * 面板自己访问 host 时能带的令牌：取自声明了 printToken 且包含这个主机的已授权工具（如 gh）。
 * 返回令牌和来自哪个工具、哪个账号；没有就是 undefined。令牌只在内存里，不落盘、不写日志。
 */
export async function integrationToken(host: string) {
  const def = INTEGRATIONS.find((d) => d.auth.printToken?.hosts.includes(host))
  if (!def?.auth.printToken) return undefined
  const hit = tokenCache.get(def.id)
  const now = Date.now()
  if (hit && now - hit.at < (hit.token ? TOKEN_TTL : TOKEN_MISS_TTL))
    return hit.token ? { token: hit.token, tool: def.name, account: hit.account } : undefined
  let token = ''
  let account = ''
  const cmd = commandPath(def)
  if (cmd) {
    const r = await capture(cmd, def.auth.printToken.args, homedir(), quietEnv(def), 8_000).catch(() => null)
    const line = r?.code === 0 ? r.stdout.trim().split('\n')[0].trim() : ''
    // 只认像令牌的一行（没有空格），别把报错文字当令牌发出去
    if (/^\S{20,}$/.test(line)) {
      token = line
      account = (await readAuth(def).catch(() => null))?.account ?? ''
    }
  }
  tokenCache.set(def.id, { at: now, token, account })
  return token ? { token, tool: def.name, account } : undefined
}

/** 退出登录、重新授权后马上生效 */
export function clearIntegrationToken() {
  tokenCache.clear()
}
