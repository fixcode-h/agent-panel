/**
 * 「远程桌面（frp）」的运行时状态：正在跑的作业（部署 / 同步 / 下载）、frpc 的连接状态，
 * 以及拼给页面的整份概览。状态一变就整份推给页面（PageSignal frp），页面不轮询。
 */
import { FRP_VERSION } from '../../../shared/tools/frp/config.ts'
import { t } from '../../../shared/i18n.ts'
import type { FrpJob, FrpOverview, FrpcState, FrpsStatus } from '../../../shared/tools/frp/schema.ts'
import { integrationState } from '../../integrations.ts'
import { overviewPusher } from '../overview-push.ts'
import { stepJobs } from '../step-job.ts'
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
/** 部署 / 同步 / 下载：同一时间只跑一个，部署和同步不能同时改服务器 */
export const {
  current: currentJob,
  run: runJob,
  step,
  cancel: cancelJob,
  clear: clearJob,
} = stepJobs<FrpJob['kind']>({
  tool: 'frp',
  title: (kind) =>
    ({ deploy: t('把 frps 部署到服务器'), sync: t('同步 frps 参数'), download: t('下载 frp 程序包') })[kind],
  busy: () => t('上一个部署 / 同步还没做完'),
  push: (now) => push(now),
})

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
    job: currentJob(),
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
