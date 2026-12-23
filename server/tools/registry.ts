/**
 * 「小工具」在服务端的登记表：每个工具的接口、面板启动后要接着做的事、面板自己重启前要记下的事，都只在这里登记一次，
 * server/index.ts 和 server/routes/extras.ts 照着表做，加工具不用再改它们。网页那边的登记表是 web/src/components/tools/registry.tsx。
 *
 * 加一个工具：这里加一项、有状态要推给页面就在 SmallToolSignal 里加一种事件；契约写进 shared/api-contract/tools.ts，
 * 词典文件登记在 shared/locales/en.ts，界面在网页那边的登记表加一项。
 */
import type { Hono } from 'hono'
import type { AppProxyLive, AppProxyOverview } from '../../shared/tools/app-proxy/schema.ts'
import type { PanOverview } from '../../shared/tools/baidu-pan/schema.ts'
import type { FrpOverview } from '../../shared/tools/frp/schema.ts'
import type { GhDownloadJob } from '../../shared/tools/gh-download.ts'
import type { ApiModule } from '../routes/module.ts'
import { autoStartAppProxy } from './app-proxy/actions.ts'
import { appProxyApi } from './app-proxy/routes.ts'
import { resumeBaiduPan } from './baidu-pan/queue.ts'
import { baiduPanApi } from './baidu-pan/routes.ts'
import { autoStartFrpc, keepFrpcOverRestart } from './frp/frpc.ts'
import { frpApi } from './frp/routes.ts'
import { ghDownloadApi } from './gh-download.ts'

/** 小工具推给页面的事件：一般是整份状态，server/page-events.ts 的 PageSignal 把这几种并进去 */
export type SmallToolSignal =
  /** 「GitHub 加速下载」的下载记录有变化 */
  | { type: 'gh-download'; jobs: GhDownloadJob[] }
  /** 「百度网盘下载」的状态变了（安装、授权、下载进度） */
  | { type: 'baidu-pan'; overview: PanOverview }
  /** 「远程桌面（frp）」的状态变了（frpc 连上 / 断开、部署进度） */
  | { type: 'frp'; overview: FrpOverview }
  /** 「程序走代理」的状态变了（代理通断、开关、安装进度） */
  | { type: 'app-proxy'; overview: AppProxyOverview }
  /** 它的连接表，一秒一次，只推给打开着那一页的浏览器（server/tools/app-proxy/live.ts） */
  | { type: 'app-proxy-live'; live: AppProxyLive }

interface SmallTool {
  /** 和网页登记表的 id 一致，接口都在 /tools/<id> 下（契约里的路径已经带着） */
  id: string
  api: () => Hono
  /** 面板启动、开始监听之后跑一次 */
  start?: () => Promise<void>
  /** 面板自己更新、重启之前跑一次，做完才重启；用户关掉面板不走这里 */
  beforeRestart?: () => Promise<void>
}

export const SMALL_TOOLS: readonly SmallTool[] = [
  { id: 'gh-download', api: ghDownloadApi },
  // 开着「面板打开时自动连」，或者面板刚自己重启、之前连着的，就连上（面板退出时 frpc 跟着停）
  { id: 'frp', api: frpApi, start: autoStartFrpc, beforeRestart: keepFrpcOverRestart },
  // 上次没下完的、定在夜里下的接着排队
  { id: 'baidu-pan', api: baiduPanApi, start: resumeBaiduPan },
  // 名单里有程序时起代理内核；内核没起来之前这些程序连不上网，不会直接出去
  { id: 'app-proxy', api: appProxyApi, start: autoStartAppProxy },
]

export const smallToolModules = (): ApiModule[] => SMALL_TOOLS.map((x) => ({ prefix: '/', app: x.api() }))

/** 各工具同时起，互不等；哪个出错由进程级的兜底提示（server/runtime/faults.ts），不影响别的 */
export function startSmallTools() {
  for (const x of SMALL_TOOLS) void x.start?.()
}

export async function smallToolsBeforeRestart() {
  for (const x of SMALL_TOOLS) await x.beforeRestart?.()
}
