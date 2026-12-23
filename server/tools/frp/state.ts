/**
 * 「远程桌面（frp）」的运行时状态：正在跑的作业（部署 / 同步 / 下载）、frpc 的连接状态，
 * 以及拼给页面的整份概览。状态一变就整份推给页面（PageSignal frp），页面不轮询。
 */
import { FRP_VERSION } from '../../../shared/tools/frp/config.ts'
import type { FrpJob, FrpOverview, FrpStep, FrpcState, FrpsStatus } from '../../../shared/tools/frp/schema.ts'
import { integrationState } from '../../integrations.ts'
import { log } from '../../log.ts'
import { overviewPusher } from '../overview-push.ts'
import { BIN_DIR, packageList } from './packages.ts'
import { configNotice, loadConfig, secretFlags } from './store.ts'

/** frpc 的运行状态：进程跟着面板，重启面板从 off 开始 */
export interface FrpcRuntime {
  state: FrpcState
  error: string
  since?: number
  /** 正在下载 frpc 时的进度，-1 是还不知道多大；不在下载时没有 */
  percent?: number
  log: string[]
  mappings: Record<string, { ok: boolean; error: string }>
}

// 模块状态：会话，frpc 跟着面板进程，面板退出一起没
export const frpc: FrpcRuntime = { state: 'off', error: '', log: [], mappings: {} }
// 模块状态：会话，同一时间只跑一个作业，重启面板后作业也没了
let job: FrpJob | null = null
// 模块状态：会话，正在跑的作业的取消开关和收尾；作业结束就清掉
let running: { stop: AbortController; done: Promise<void> } | null = null

export const currentJob = () => job

// 模块状态：会话，最近一次查到的服务器 frps 情况；重启面板后要再查（打开页面时自动查一次）
let frpsLast: FrpsStatus | null = null
export const setFrpsStatus = (v: FrpsStatus | null) => {
  frpsLast = v
  push()
}

const CLI_TTL = 60_000
// 模块状态：缓存，丢了重查；推送很频繁（进度每 400 毫秒），不能每次都起 aliyun 进程查登录
let aliyunCli: { at: number; v: FrpOverview['aliyunCli'] } | undefined
// 模块状态：会话，正在查的那一次；查一次要好几秒，打开页面和推送撞在一起时共用它，不各起一遍进程
let aliyunAsk: Promise<FrpOverview['aliyunCli']> | undefined
export function aliyunCliState(): Promise<FrpOverview['aliyunCli']> {
  if (aliyunCli && Date.now() - aliyunCli.at < CLI_TTL) return Promise.resolve(aliyunCli.v)
  if (aliyunAsk) return aliyunAsk
  const ask: Promise<FrpOverview['aliyunCli']> = integrationState('aliyun')
    .catch(() => undefined)
    .then((s) => {
      // 查到一半又要求重查：手上这份是登录前的，不记、也不给出去，等新的那份
      if (aliyunAsk !== ask) return aliyunCliState()
      const v = { installed: !!s?.installed, authed: !!s?.authed, account: s?.account ?? '' }
      aliyunCli = { at: Date.now(), v }
      aliyunAsk = undefined
      return v
    })
  return (aliyunAsk = ask)
}
/** 页面打开时重查一次（刚在账号授权里登录完回来）；正在查的那一次可能是登录前开始的，也不共用 */
export const refreshAliyunCli = () => {
  aliyunCli = undefined
  aliyunAsk = undefined
}

export async function overview(): Promise<FrpOverview> {
  // 查阿里云登录可能要好几秒，先等它；后面取 frpc、作业的状态时不再等，给出去的才是现在的
  const cli = await aliyunCliState()
  const secrets = await secretFlags()
  const config = await loadConfig()
  return {
    config,
    configNotice: configNotice(),
    secrets,
    version: FRP_VERSION,
    packages: packageList(config.deployed.arch || 'x86_64'),
    binDir: BIN_DIR,
    frpc: {
      state: frpc.state,
      error: frpc.error,
      since: frpc.since,
      percent: frpc.percent,
      log: frpc.log.slice(-60),
    },
    mappingStates: frpc.mappings,
    job,
    windows: process.platform === 'win32',
    aliyunCli: cli,
    frps: frpsLast,
  }
}

/** 推给打开着的页面：状态变化马上推，进度这类高频的按 400 毫秒合并 */
export const push = overviewPusher({
  scope: 'frp',
  make: async () => ({ type: 'frp', overview: await overview() }),
  soonMs: 0,
  slowMs: 400,
})

/**
 * 跑一个作业：已经有在跑的就报错（部署和同步不能同时改服务器）。马上返回，出错写在作业上（页面显示），不抛给调用方。
 * work 里等的每一件事都要接住 signal（传下去，或用 abortable 包一层）：取消后靠它们马上结束，作业才放得开
 */
export function runJob(
  kind: FrpJob['kind'],
  steps: Omit<FrpStep, 'state' | 'detail'>[],
  work: (signal: AbortSignal) => Promise<void>,
) {
  if (job?.running) throw new Error('busy')
  job = {
    kind,
    steps: steps.map((s) => ({ ...s, state: 'wait', detail: '' })),
    running: true,
    error: '',
    startedAt: Date.now(),
  }
  push()
  const stop = new AbortController()
  const done = work(stop.signal).then(
    () => endJob(),
    (e: Error) => {
      if (stop.signal.aborted) log.info('frp', '作业已取消', { kind })
      else log.warn('frp', '作业没有完成', { kind, error: e.message })
      endJob(e.message)
    },
  )
  running = { stop, done }
}

/** 取消正在跑的作业，等它收完尾；没有在跑的什么都不做 */
export async function cancelJob() {
  running?.stop.abort()
  await running?.done
}

/** 改一步的状态；进入 run 时把前面还在 run 的标成 ok */
export function step(id: string, patch: Partial<FrpStep>, now = true) {
  if (!job) return
  const s = job.steps.find((x) => x.id === id)
  if (!s) return
  if (patch.state === 'run') for (const x of job.steps) if (x !== s && x.state === 'run') x.state = 'ok'
  Object.assign(s, patch)
  push(now)
}

function endJob(error = '') {
  if (!job) return
  running = null
  job.running = false
  job.error = error
  job.endedAt = Date.now()
  for (const s of job.steps) {
    if (s.state === 'run') s.state = error ? 'fail' : 'ok'
    if (error && s.state === 'wait') s.state = 'skip'
  }
  push()
}

export const clearJob = () => {
  if (job?.running) return
  job = null
  push()
}
