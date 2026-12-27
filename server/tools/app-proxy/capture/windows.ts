/**
 * Windows 的接管组件：ProxiFyre 把名单里的程序的连接转进代理内核，内核由系统服务 AgentPanelProxyKernel 跑，
 * AgentPanelNetGuard（net-guard-source.ts）管着 ProxiFyre 并兜底。三个都跟着 Windows 启动，不靠面板开着。
 *
 * 面板不直接碰这两个服务：把名单写进 C:\ProgramData\AgentPanel\app-proxy，兜底服务看到后先拦住名单里的程序，
 * 换好 ProxiFyre 的配置、等它跑起来再放行，结果写在它自己目录的 status.txt。所以平时用不着管理员权限。
 */
import { createHash } from 'node:crypto'
import { existsSync, watch, type FSWatcher } from 'node:fs'
import { copyFile, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { z } from 'zod'
import { t } from '../../../../shared/i18n.ts'
import { buildProxifyreConfig, matchPath } from '../../../../shared/tools/app-proxy/capture-config.ts'
import { MIHOMO_VERSION, PROXIFYRE_VERSION } from '../../../../shared/tools/app-proxy/packages.ts'
import type { AppProxyConfig, CaptureStatus } from '../../../../shared/tools/app-proxy/schema.ts'
import { udpPrograms } from '../../../../shared/tools/app-proxy/udp.ts'
import { abortError } from '../../../exec/abortable.ts'
import { runPowerShell } from '../../../exec/powershell.ts'
import { capture } from '../../../exec/process.ts'
import { log } from '../../../log.ts'
import type { KernelServiceAt } from '../kernel-service.ts'
import { ensureKernel, fetchCaptureFiles, kernelPath } from '../packages.ts'
import { APP_PROXY_DIR } from '../store.ts'
import { NET_GUARD_CS, NET_GUARD_VERSION } from './net-guard-source.ts'
import { INSTALL_PS, RUN_AS_PS, UNINSTALL_PS } from './setup-scripts.ts'
import type { StepDef, StepPatch } from '../../step-job.ts'
import type { CaptureEngine } from './types.ts'

const GUARD_DIR = path.join(process.env.ProgramFiles ?? 'C:\\Program Files', 'AgentPanel', 'NetGuard')
const INPUT_DIR = path.join(process.env.ProgramData ?? 'C:\\ProgramData', 'AgentPanel', 'app-proxy')
const SETUP_DIR = path.join(APP_PROXY_DIR, 'setup')
const STATUS_FILE = path.join(GUARD_DIR, 'status.txt')
/** 跑内核的系统服务，也是它的管道名；它用的内核是装的时候拷过去的一份 */
const CORE = 'AgentPanelProxyKernel'
const CORE_BIN = path.join(GUARD_DIR, 'mihomo.exe')

/** 微软运行库：ProxiFyre 用它编译，版本太旧起不来 */
const VC_MIN = '14.44.35211'

const Installed = z.object({
  version: z.string(),
  guardVersion: z.number(),
  /** 空串 = 第 1 版的组件：没有跑内核的服务，也不认识「转 UDP」 */
  kernelVersion: z.string().default(''),
  reboot: z.boolean().default(false),
})

async function readInstalled() {
  const raw = await readFile(path.join(GUARD_DIR, 'installed.json'), 'utf8').catch(() => '')
  try {
    return raw ? Installed.parse(JSON.parse(raw)) : null
  } catch {
    // 安装到一半断电：当没装好，重新装一遍
    return null
  }
}

/** 兜底服务写的状态，一行一个「键=值」 */
export function parseGuardStatus(text: string) {
  const of = (k: string) => new RegExp(`^${k}=(.*)$`, 'm').exec(text)?.[1]?.trim() ?? ''
  return { state: of('state'), rev: of('rev'), error: of('error') }
}
const guardStatus = async () => parseGuardStatus(await readFile(STATUS_FILE, 'utf8').catch(() => ''))

/** 服务的状态：sc 的 STATE 那行里的英文名各语言系统都一样 */
async function service(name: string): Promise<'missing' | 'running' | 'stopped'> {
  const r = await capture('sc.exe', ['query', name], process.cwd())
  if (r.code === 1060 || /\b1060\b/.test(r.stdout)) return 'missing'
  return /STATE\s*:\s*\d+\s+RUNNING/.test(r.stdout) ? 'running' : 'stopped'
}

/** 组件报的英文错误换成能看懂的一句 */
export function guardErrorText(e: string) {
  if (!e) return ''
  if (/ProxiFyre is not installed/i.test(e)) return t('接管组件 ProxiFyre 不见了，重新安装一次')
  if (/ProxiFyre stopped right after start/i.test(e))
    return t('接管组件 ProxiFyre 一启动就退出，驱动可能要重启电脑才生效')
  const bare = /^not covered: (.*)$/.exec(e)?.[1]
  if (bare !== undefined)
    return t(
      '现在上网走的是「{name}」，这块网卡上的流量转不进代理，名单里的程序先停着。多半是别的代理软件或 VPN 开着虚拟网卡（TUN），在那个软件里关掉它；要是平时上网就用这块网卡，重启一次电脑',
      { name: bare },
    )
  if (/^WFP/.test(e)) return t('系统防火墙规则没写进去：{e}', { e })
  return e
}

async function status(): Promise<CaptureStatus> {
  const base = { supported: true, engine: 'ProxiFyre', version: PROXIFYRE_VERSION }
  const [installed, guard, engine] = await Promise.all([
    readInstalled(),
    service('AgentPanelNetGuard'),
    service('ProxiFyreService'),
  ])
  if (!installed || guard === 'missing' || engine === 'missing')
    return { ...base, version: installed?.version ?? '', state: 'missing', detail: '', guard: 'missing', full: false }
  const full = !!installed.kernelVersion
  if (guard !== 'running')
    return {
      ...base,
      full,
      state: 'error',
      detail: t('接管服务停着，名单里的程序暂时走不了代理。在「服务」里启动 Agent Panel NetGuard，或者重新安装一次'),
      guard: 'error',
    }
  const s = await guardStatus()
  const old =
    installed.version !== PROXIFYRE_VERSION ||
    installed.guardVersion !== NET_GUARD_VERSION ||
    installed.kernelVersion !== MIHOMO_VERSION
  const detail = !full
    ? t('接管组件要更新一次：更新后面板关着、重启电脑都照样走代理，UDP 也能转进代理')
    : old
      ? t('接管组件有新版本，点「重新安装」更新')
      : ''
  if (s.state === 'error')
    return {
      ...base,
      full,
      state: 'error',
      detail:
        installed.reboot && !s.error.startsWith('not covered') ? t('驱动要重启电脑才生效') : guardErrorText(s.error),
      guard: 'on',
    }
  // 名单空着时接管组件不用跑
  const state = s.state === 'running' ? 'running' : s.state === 'starting' ? 'starting' : 'stopped'
  return { ...base, version: installed.version, state, detail, guard: 'on', full }
}

async function kernelService(): Promise<KernelServiceAt | undefined> {
  if (!(await readInstalled())?.kernelVersion) return undefined
  return {
    pipe: `\\\\.\\pipe\\${CORE}`,
    why: async () =>
      (await service(CORE)) === 'stopped'
        ? t('代理内核的服务停着，在「服务」里启动 Agent Panel Proxy Kernel，或者重新安装一次接管组件')
        : t('代理内核的服务没有回应，重新安装一次接管组件'),
  }
}

// —— 安装 ——

/** 脚本按「步骤 状态 说明」写进度，一行一条 */
function follow(file: string, step: StepPatch) {
  let seen = 0
  const read = async () => {
    const lines = (await readFile(file, 'utf8').catch(() => '')).split('\n').slice(0, -1)
    for (const line of lines.slice(seen)) {
      const [id = '', state = '', detail = ''] = line.split('\t')
      if (state === 'run' || state === 'ok' || state === 'fail' || state === 'skip')
        step(id, { state, detail: state === 'fail' ? setupErrorText(detail) : state === 'skip' ? t('已经有了') : '' })
    }
    seen = Math.max(seen, lines.length)
    return lines
  }
  const w = watch(path.dirname(file), (_e, name) => {
    if (!name || name === path.basename(file)) void read()
  })
  return { read, close: () => w.close() }
}

async function elevated(name: string, script: string, step: StepPatch) {
  const file = path.join(SETUP_DIR, `${name}.ps1`)
  const progress = path.join(SETUP_DIR, 'progress.txt')
  await mkdir(SETUP_DIR, { recursive: true })
  await writeFile(file, script)
  await writeFile(progress, '')
  const f = follow(progress, step)
  try {
    const r = await runPowerShell(RUN_AS_PS, {
      cwd: SETUP_DIR,
      env: [{ key: 'AP_SCRIPT', value: file }],
      timeoutMs: 15 * 60_000,
    })
    const lines = await f.read()
    if (r.code === 0) return
    if (r.code === 223) throw new Error(t('你在管理员确认框里点了「否」，什么都没装。想装的时候再点一次'))
    const failed = lines.map((l) => l.split('\t')).find((l) => l[1] === 'fail')
    throw new Error(
      setupErrorText(failed?.[2] ?? '') ||
        r.stderr.trim().slice(-300) ||
        t('没拿到管理员权限，或者安装脚本被安全软件拦了'),
    )
  } finally {
    f.close()
  }
}

export function setupErrorText(e: string) {
  if (/msiexec exit 1618/.test(e)) return t('Windows 正在装别的软件，等它装完再试')
  if (/msiexec exit 1625|msiexec exit 1260/.test(e)) return t('这台电脑的管理策略不允许装这个组件')
  if (/SHA256 mismatch/.test(e)) return t('安装包核对不上，已停下。再点一次会重新下载')
  if (/vc_redist/.test(e)) return t('微软运行库没装上（{e}）', { e })
  if (/^csc/.test(e)) return t('兜底服务没编译出来：{e}', { e: e.slice(0, 300) })
  return e
}

async function install(step: StepPatch, signal: AbortSignal) {
  step('kernel', { state: 'run' })
  await ensureKernel({
    signal,
    onPercent: (percent) => step('kernel', { percent }, false),
    onSource: (detail) => step('kernel', { detail }),
  })
  step('download', { state: 'run' })
  const files = await fetchCaptureFiles((id) => ({
    signal,
    onPercent: (percent) => step('download', { percent }, false),
    onSource: (label) => step('download', { detail: `${id === 'driver' ? 'WinpkFilter' : 'ProxiFyre'} · ${label}` }),
  }))
  const guard = path.join(SETUP_DIR, 'NetGuard.cs')
  await writeFile(guard, NET_GUARD_CS)
  for (const f of files) {
    const to = path.join(SETUP_DIR, f.file)
    if (path.resolve(f.path) !== path.resolve(to)) await copyFile(f.path, to)
  }
  // 服务要用的那一份内核：放进 Program Files，普通程序改不了
  const kernel = path.join(SETUP_DIR, 'mihomo.exe')
  await copyFile(kernelPath(), kernel)
  const of = (id: string) => {
    const f = files.find((x) => x.id === id)!
    return { file: f.file, sha256: f.sha256 }
  }
  await writeFile(
    path.join(SETUP_DIR, 'setup.json'),
    JSON.stringify({
      version: PROXIFYRE_VERSION,
      guardVersion: NET_GUARD_VERSION,
      driver: of('driver'),
      proxifyre: of('proxifyre'),
      guard: { file: 'NetGuard.cs', sha256: createHash('sha256').update(NET_GUARD_CS).digest('hex') },
      kernel: {
        file: 'mihomo.exe',
        sha256: createHash('sha256')
          .update(await readFile(kernel))
          .digest('hex'),
      },
      kernelVersion: MIHOMO_VERSION,
      vcArch: process.arch === 'arm64' ? 'ARM64' : 'X64',
      vcMin: VC_MIN,
      vcUrl: `https://aka.ms/vs/17/release/vc_redist.${process.arch === 'arm64' ? 'arm64' : 'x64'}.exe`,
    }),
  )
  // 再往下就停不下来了：下载刚完时点的取消还来得及
  if (signal.aborted) throw abortError(signal)
  step('admin', { state: 'run', detail: t('在弹出的 Windows 确认框里点「是」') })
  await elevated('install', INSTALL_PS, step)
  lastApplied = ''
  startWatch()
}

async function uninstall(step: StepPatch) {
  stopWatch()
  step('admin', { state: 'run', detail: t('在弹出的 Windows 确认框里点「是」') })
  await elevated('uninstall', UNINSTALL_PS, step)
  lastApplied = ''
}

// —— 名单 ——

// 模块状态：会话，上次写进去的内容：没变就不写，免得兜底服务白白重启接管组件
let lastApplied = ''
// 模块状态：排队，连着改几次名单依次写
let queue: Promise<unknown> = Promise.resolve()

async function put(file: string, text: string) {
  const tmp = `${file}.${process.pid}.tmp`
  await writeFile(tmp, text)
  await rename(tmp, file)
}

async function applyNow(config: AppProxyConfig, others: number[]) {
  const installed = await readInstalled()
  if (!installed) return
  const full = !!installed.kernelVersion
  const apps = [
    ...others.map((p) => `#port ${p}`),
    ...(full ? udpPrograms(config).map((p) => `#udp ${matchPath(p.exe)}`) : []),
    ...config.programs.map((p) => matchPath(p.exe)),
  ]
  const conf = JSON.stringify(buildProxifyreConfig(config, full ? [CORE_BIN, kernelPath()] : [kernelPath()]))
  const body = `${conf}\n${apps.join('\n')}`
  if (body === lastApplied) return
  const rev = createHash('sha256').update(body).digest('hex').slice(0, 16)
  // 面板重启后名单没变：服务那边已经是这一份，不用再写
  if ((await guardStatus()).rev !== rev) {
    await mkdir(INPUT_DIR, { recursive: true })
    await put(path.join(INPUT_DIR, 'proxifyre.json'), conf)
    // 名单后写：服务按它第一行的编号判断要不要重新配置
    await put(path.join(INPUT_DIR, 'apps.txt'), `#rev ${rev}\n${apps.join('\n')}\n`)
    const until = Date.now() + 30_000
    for (;;) {
      const s = await guardStatus()
      if (s.rev === rev && s.state !== 'starting') break
      if (Date.now() > until) throw new Error(t('接管组件 30 秒没有回应，名单里的程序现在可能上不了网'))
      await new Promise((r) => setTimeout(r, 200))
    }
    log.info('app-proxy', '接管名单已更新', { programs: config.programs.length, others: others.length })
  }
  lastApplied = body
}

function apply(config: AppProxyConfig, others: number[]) {
  const run = () => applyNow(config, others)
  const p = queue.then(run, run)
  queue = p.catch(() => {})
  return p
}

// 模块状态：会话，看着兜底服务的状态文件
let watcher: FSWatcher | undefined
let onChange = () => {} // 模块状态：接线，启动时登记
function stopWatch() {
  watcher?.close()
  watcher = undefined
}
function startWatch() {
  if (watcher || !existsSync(GUARD_DIR)) return
  watcher = watch(GUARD_DIR, (_e, name) => {
    if (!name || name === 'status.txt') onChange()
  })
  // 目录被卸载程序删掉时会报错：停下就行，重装后再看
  watcher.on('error', stopWatch)
}

/** 这几步由提权的脚本一口气做完：普通权限的面板停不掉它，断在装驱动的半路上网还可能出问题，所以不给取消 */
const byWindows = (steps: StepDef[]) =>
  steps.map((s) => ({ ...s, noCancel: t('已经交给 Windows 在装或卸驱动，中途停不下来，等它做完') }))

export const windowsCapture: CaptureEngine = {
  id: 'windows',
  supported: () => process.platform === 'win32' && (process.arch === 'x64' || process.arch === 'arm64'),
  installSteps: () => [
    { id: 'kernel', title: t('下载代理内核 mihomo') },
    { id: 'download', title: t('下载接管组件和驱动') },
    ...byWindows([
      { id: 'admin', title: t('管理员确认') },
      { id: 'runtime', title: t('检查微软运行库') },
      { id: 'driver', title: t('安装驱动 WinpkFilter') },
      { id: 'proxifyre', title: t('安装接管组件 ProxiFyre') },
      { id: 'guard', title: t('安装兜底服务') },
      { id: 'core', title: t('让代理内核跟 Windows 一起启动') },
      { id: 'start', title: t('启动') },
    ]),
  ],
  uninstallSteps: () =>
    byWindows([
      { id: 'admin', title: t('管理员确认') },
      { id: 'guard', title: t('去掉防火墙规则和兜底服务') },
      { id: 'core', title: t('停掉并去掉代理内核的服务') },
      { id: 'proxifyre', title: t('卸载接管组件 ProxiFyre') },
      { id: 'driver', title: t('卸载驱动 WinpkFilter') },
      { id: 'clean', title: t('清理文件') },
    ]),
  status,
  install,
  uninstall: async (step) => {
    await uninstall(step)
    await rm(path.join(SETUP_DIR, 'progress.txt'), { force: true })
  },
  apply,
  kernelService,
  logDir: GUARD_DIR,
  watch: (fn) => {
    onChange = fn
    startWatch()
  },
}
