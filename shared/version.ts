/** 面板自己的版本和 GitHub Releases 上的包：设置里「版本更新」用，服务端共用 */
import type { DataGap } from './data.ts'

export const REPO = 'fixcode-h/agent-panel'

/** 设置「版本更新」里「最近的版本」列几个包；服务端共用 */
export const RECENT_RELEASES = 10

export interface AppRelease {
  /** 例如 v0.11.22-dev */
  tag: string
  version: string
  /** 预览版（dev 分支出的包） */
  prerelease: boolean
  publishedAt: string
  /** 更新说明（Markdown） */
  notes: string
  /** Release 页面 */
  url: string
  /** 包的下载地址（tar.gz 和 zip） */
  tarUrl: string
  zipUrl: string
  /** 包的 SHA256 校验文件；早期的包没有 */
  sumsUrl?: string
  /**
   * 同一个安装包、校验文件在 GitHub API 上的地址（releases/assets/<id>）：下载时最先走它。
   * 只有从 API 读到的列表有；从 Release feed 补上的版本下载前再按 tag 问一次 API
   */
  assetApiUrl?: string
  sumsApiUrl?: string
  size: number
}

export interface AppReleases {
  /** 当前运行的版本；从源码运行时是 package.json 的版本 */
  current: string
  /** 是否从发布的包运行；只有包能在设置里更新 */
  packaged: boolean
  /** 更新前留下的上一个版本，可以退回；没有时为空 */
  previous?: string
  /** 最近的几个包，新的在前 */
  releases: AppRelease[]
  /** 比当前新的包（正式版只看正式版，预览版看全部） */
  update?: AppRelease
  /** 上次从 GitHub 读到发布列表的时间 */
  checkedAt?: string
  /**
   * GitHub 限流到这一刻（ISO）：存在时说明 releases 是上次的结果，不是刚刚查到的。
   * 页面据此显示温和提示，而不是当成检查失败
   */
  limitedUntil?: string
  /**
   * 这次结果从哪来：api 是 GitHub API（或它之前的完整缓存），feed 是 API 被限流 / 不可用时
   * 从 Release 的 Atom feed 读到的最新版本。feed 只有版本号，没有安装包地址
   */
  source?: 'api' | 'feed'
  /** Release feed 最近一次读到的时间（ISO） */
  feedCheckedAt?: string
  error?: string
}

/** 被强制更新打断的任务：新版本启动后弹窗问用户要不要继续 */
export interface InterruptedTask {
  id: string
  title: string
  /** 空表示聊天（不属于任何项目） */
  projectId: string
  projectName: string
  /** 被打断时正在做的事：正在执行的节点标题，没有时用最后一条要求 */
  doing: string
}

export interface InterruptedTasks {
  /** 这次强制更新的时间；没有记录时为空 */
  at: string
  /** 用户已经处理过这次记录：页面不再自动弹窗 */
  acknowledged: boolean
  tasks: InterruptedTask[]
}

export interface AppUpdateJob {
  id: string
  tag: string
  /** confirm：下载好的旧版本读不全现在的数据，停下来等用户在 pkg 上确认（确认后按本地安装包接着装） */
  status: 'running' | 'done' | 'failed' | 'confirm'
  /** 当前阶段的说明 */
  phase: string
  received: number
  total: number
  /** 下载完了，在等正在执行的任务、后台作业结束；这时可以强制更新 */
  waiting?: boolean
  /** 最近一次有进展的时间（ISO）：判断卡住了没有用 */
  updatedAt?: string
  error?: string
  /** 正在从哪个来源下载（GitHub API、原地址、镜像 xx）：卡住时用户看得出在等谁 */
  source?: string
  /** 已经放弃的来源和原因，按尝试顺序 */
  attempts?: { source: string; error: string }[]
  /** status 是 confirm 时：等确认的那个包，和它读不了哪些数据 */
  pkg?: LocalPackageInfo
}

/** 换成读不全现在这份数据的旧版本时：keep 只换程序、数据留在现在的样子；restore 连数据一起回到升级前 */
export type DataChoice = 'keep' | 'restore'

/** 能退回哪个版本（没有时为空），和它读不了哪些数据 */
export interface RollbackInfo {
  version: string
  data?: DataGap
}

/** 收下并检查过的本地安装包：页面拿它请用户确认，再按 id 安装 */
export interface LocalPackageInfo {
  id: string
  version: string
  /** 包对应的系统（win / mac / linux）；早期不分平台的通用包为空 */
  os: string
  /** 这个版本读不全现在的数据（装的是旧版本）：确认框要写明会看不到什么、给出选择 */
  data?: DataGap
}

/**
 * 已经开始、还没结束的更新（在 /app/install 撞上 409 时一并返回）。
 * 光有一句「正在更新」看不出来卡在哪，页面拿到它就能直接显示进度和「强制更新」
 */
export interface AppUpdateBusy {
  /** 正在跑的那个更新；可能已经卡住，见 stale */
  job: AppUpdateJob
  /** 超过 STALE_UPDATE_MS 没有进展，下一次点更新会把它作废重新开始 */
  stale: boolean
}

/** 更新多久没有进展算卡住：下载卡住、等任务结束等太久都按这个算 */
export const STALE_UPDATE_MS = 10 * 60_000

/** v0.11.22-dev → [0, 11, 22, 预览版] */
export function parseVersion(v: string) {
  const m = /^v?(\d+)\.(\d+)\.(\d+)(-dev)?/.exec(v.trim())
  return m ? { nums: [Number(m[1]), Number(m[2]), Number(m[3])], dev: !!m[4] } : null
}

/** 比较两个版本，a 新返回正数；版本号相同时正式版比预览版新 */
export function compareVersions(a: string, b: string) {
  const x = parseVersion(a)
  const y = parseVersion(b)
  if (!x || !y) return 0
  for (let i = 0; i < 3; i++) if (x.nums[i] !== y.nums[i]) return x.nums[i] - y.nums[i]
  return Number(y.dev) - Number(x.dev)
}

/** 被 GitHub 限流后默认多久内不再请求；响应里带了 retry-after / x-ratelimit-reset 时按它算 */
export const LIMIT_COOLDOWN_MS = 15 * 60_000

/**
 * 限流要等到什么时候：优先 retry-after（秒），其次 x-ratelimit-reset（Unix 秒），
 * 都没有时按默认冷却时间算。这两个头只有 403 / 429 才可能带。
 * 服务端共用：两边的请求路径不同，限流的处理要一致。
 */
export function rateLimitUntil(res: Response, now = Date.now()) {
  const retry = Number(res.headers.get('retry-after'))
  if (Number.isFinite(retry) && retry > 0) return now + retry * 1000
  const reset = Number(res.headers.get('x-ratelimit-reset'))
  if (Number.isFinite(reset) && reset > 0 && reset * 1000 > now) return reset * 1000
  return now + LIMIT_COOLDOWN_MS
}

/**
 * 距限流恢复还有几分钟：向上取整、至少 1 分钟。
 * 服务端报错文案和页面提示共用这一个口径，两边不会差一分钟
 */
export function minutesUntil(until: number | string, now = Date.now()) {
  const at = typeof until === 'string' ? Date.parse(until) : until
  return Number.isNaN(at) ? 1 : Math.max(1, Math.ceil((at - now) / 60_000))
}

/** 有没有可以更新到的包：正在用正式版的只提示正式版，用预览版的提示更新的任何包 */
export function pickUpdate(current: string, releases: AppRelease[]) {
  const cur = parseVersion(current)
  if (!cur) return undefined
  return releases
    .filter((r) => (cur.dev || !r.prerelease) && compareVersions(r.version, current) > 0)
    .sort((a, b) => compareVersions(b.version, a.version))[0]
}

/**
 * 面板里显示的「这一版改了什么」：去掉 Release 说明开头的「## Agent 面板 vX 更新」和「### 下载」及之后的安装说明，
 * 只留新功能 / 改进 / 修复这几节；整段都没有（老版本的说明格式不同）时原样返回
 */
export function releaseChanges(notes: string) {
  let text = notes.replace(/\r\n/g, '\n')
  const cut = text.search(/^###\s*下载\s*$/m)
  if (cut >= 0) text = text.slice(0, cut)
  text = text.replace(/^##\s+Agent 面板\s+v\S+.*\n/, '').trim()
  return text || notes.trim()
}

/**
 * 从当前版本升到 target 会经过哪些版本（不含当前、含 target），新的在前：
 * 有新版本时把中间每一版的改动都列出来，跳过几版更新也不会漏看。正式版只算正式版，预览版全算
 */
export function releasesSince(releases: AppRelease[], current: string, target: AppRelease) {
  const pre = !!parseVersion(current)?.dev
  return releases.filter(
    (r) =>
      (pre || !r.prerelease) &&
      compareVersions(r.version, current) > 0 &&
      compareVersions(r.version, target.version) <= 0,
  )
}
