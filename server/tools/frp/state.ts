/**
 * 「远程桌面（frp）」的运行时状态：正在跑的作业（部署 / 同步 / 下载）、frpc 的连接状态，
 * 以及拼给页面的整份概览。状态一变就整份推给页面（PageSignal frp），页面不轮询。
 */
import { FRP_VERSION } from '../../../shared/tools/frp/config.ts'
import type { FrpJob, FrpOverview, FrpStep, FrpcState, FrpsStatus } from '../../../shared/tools/frp/schema.ts'
import { integrationState } from '../../integrations.ts'
import { signalPages } from '../../page-events.ts'
import { BIN_DIR, packageList } from './packages.ts'
import { configNotice, loadConfig, secretFlags } from './store.ts'

/** frpc 的运行状态：进程跟着面板，重启面板从 off 开始 */
export interface FrpcRuntime {
  state: FrpcState
  error: string
  since?: number
  log: string[]
  mappings: Record<string, { ok: boolean; error: string }>
}

// 模块状态：会话，frpc 跟着面板进程，面板退出一起没
export const frpc: FrpcRuntime = { state: 'off', error: '', log: [], mappings: {} }
// 模块状态：会话，同一时间只跑一个作业，重启面板后作业也没了
let job: FrpJob | null = null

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
export async function aliyunCliState(): Promise<FrpOverview['aliyunCli']> {
  if (aliyunCli && Date.now() - aliyunCli.at < CLI_TTL) return aliyunCli.v
  const s = await integrationState('aliyun').catch(() => undefined)
  const v = { installed: !!s?.installed, authed: !!s?.authed, account: s?.account ?? '' }
  aliyunCli = { at: Date.now(), v }
  return v
}
/** 页面打开时重查一次（刚在账号授权里登录完回来） */
export const refreshAliyunCli = () => {
  aliyunCli = undefined
}

export async function overview(): Promise<FrpOverview> {
  const config = await loadConfig()
  return {
    config,
    configNotice: configNotice(),
    secrets: await secretFlags(),
    version: FRP_VERSION,
    packages: packageList(config.deployed.arch || 'x86_64'),
    binDir: BIN_DIR,
    frpc: { state: frpc.state, error: frpc.error, since: frpc.since, log: frpc.log.slice(-60) },
    mappingStates: frpc.mappings,
    job,
    windows: process.platform === 'win32',
    aliyunCli: await aliyunCliState(),
    frps: frpsLast,
  }
}

// 模块状态：会话，节流推送的定时器
let pushTimer: NodeJS.Timeout | undefined
/** 推给打开着的页面：状态变化马上推，进度这类高频的按 400 毫秒合并 */
export function push(now = true) {
  const send = () => void overview().then((o) => signalPages({ type: 'frp', overview: o }))
  if (now) {
    if (pushTimer) clearTimeout(pushTimer)
    pushTimer = undefined
    send()
    return
  }
  if (pushTimer) return
  pushTimer = setTimeout(() => {
    pushTimer = undefined
    send()
  }, 400)
  pushTimer.unref?.()
}

/** 开一个作业：已经有在跑的就报错（部署和同步不能同时改服务器） */
export function beginJob(kind: FrpJob['kind'], steps: Omit<FrpStep, 'state' | 'detail'>[]) {
  if (job?.running) throw new Error('busy')
  job = {
    kind,
    steps: steps.map((s) => ({ ...s, state: 'wait', detail: '' })),
    running: true,
    error: '',
    startedAt: Date.now(),
  }
  push()
  return job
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

export function endJob(error = '') {
  if (!job) return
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
