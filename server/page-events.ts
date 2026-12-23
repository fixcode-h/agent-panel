import { Hono } from 'hono'
import { streamSSE } from 'hono/streaming'
import { randomUUID } from 'node:crypto'
import type { McpToolTitles } from '../shared/mcp-catalog/tool-titles.ts'
import type { GhDownloadJob } from '../shared/tools/gh-download.ts'
import type { FrpOverview } from '../shared/tools/frp/schema.ts'
import type { PanOverview } from '../shared/tools/baidu-pan/schema.ts'
import type { AppProxyLive, AppProxyOverview } from '../shared/tools/app-proxy/schema.ts'
import type { FileIndexStatus } from '../shared/file-index/types.ts'
import type { BgJob } from '../shared/jobs/types.ts'
import type { CallRecord } from '../shared/tool-gateway/types.ts'
import type { ProgramOffer } from '../shared/local-programs/defs.ts'
import type { ChangedResource, ChangedSignal } from '../shared/live/changed.ts'
import type { PanelFault } from '../shared/live/panel-fault.ts'

/**
 * 托盘要页面做的事：点图标时把已经打开的面板切到前台（focus），右键「设置」时顺便打开设置（view）。
 * 浏览器不让外面的程序切换标签页，所以由页面把标题临时加上 mark，托盘按标题找到这个标签页再切过去。
 */
export type PageSignal =
  | { type: 'focus'; mark: string; view?: 'settings' }
  /** Agent 经动作表（server/app-actions）要页面做的界面操作，页面在 web/src/lib/ui-actions.ts 里找处理函数 */
  | { type: 'ui'; action: string; args: Record<string, unknown> }
  /** 插件服务端推给自己网页部分的事件（插件接口 7，PluginServerContext.pages），页面在 web/src/plugins/events.ts 分给订阅的插件 */
  | { type: 'plugin'; plugin: string; event: string; data: unknown }
  /** 别家 MCP 服务的工具显示名有变化（server/mcp-catalog/external-titles.ts），整份推给页面 */
  | { type: 'mcp-titles'; titles: McpToolTitles }
  /** 小工具「GitHub 加速下载」的下载记录有变化（server/tools/gh-download.ts），整份推给页面 */
  | { type: 'gh-download'; jobs: GhDownloadJob[] }
  /** 小工具「远程桌面（frp）」的状态变了（frpc 连上 / 断开、部署进度，server/tools/frp/state.ts），整份推给页面 */
  | { type: 'frp'; overview: FrpOverview }
  /** 小工具「百度网盘下载」的状态变了（安装、授权、下载进度，server/tools/baidu-pan/state.ts），整份推给页面 */
  | { type: 'baidu-pan'; overview: PanOverview }
  /** 小工具「程序走代理」的状态变了（代理通断、开关、安装进度，server/tools/app-proxy/state.ts），整份推给页面 */
  | { type: 'app-proxy'; overview: AppProxyOverview }
  /** 它的连接表，一秒一次，只推给打开着那一页的浏览器（server/tools/app-proxy/live.ts） */
  | { type: 'app-proxy-live'; live: AppProxyLive }
  /** 项目文件索引的状态变了（建立进度、建好、出错，server/file-index/registry.ts），项目设置的状态卡跟着变 */
  | { type: 'file-index'; projectId: string; status: FileIndexStatus }
  /** 后台作业有变化（server/jobs/registry.ts），整份推给页面，侧栏底部的作业列表跟着变 */
  | { type: 'bg-jobs'; jobs: BgJob[] }
  /** 工具网关记了一条调用、或给某条补上了执行结果（server/tool-gateway/call-log.ts），设置「调用记录」页跟着变 */
  | { type: 'tool-call'; call: CallRecord }
  /** 面板要用的本机程序没装、问用户装不装（server/local-programs/offers.ts），整份推给页面，输入框上方的卡片跟着变 */
  | { type: 'local-programs'; offers: ProgramOffer[] }
  /** 有一处出错没人接住，但面板不用退出（server/runtime/faults.ts）：弹一条提示 */
  | { type: 'panel-fault'; fault: PanelFault }
  /** 某一类数据变了，页面里用到的地方重新取（shared/live/changed.ts）；不带数据本身 */
  | ChangedSignal
  /**
   * 这个浏览器开着的页面太多了，在后台的让出连接、切回前台再连（web/src/lib/live/page-stream.ts）。
   * keep 是刚连上的那个：就算它也在后台也留着，托盘切页面、系统通知总得有一个页面收得到
   */
  | { type: 'yield'; keep: string }

interface Page {
  push: (s: PageSignal) => void
  /** 写到连接上，页面收下了才返回；数据在返回之前就序列化好 */
  send: (event: string, data: unknown) => Promise<void>
  /** 哪个浏览器（User-Agent）：连接上限是每个浏览器各算各的，让出连接也按浏览器来 */
  browser: string
}
/** 每条连接一个 id（连上时随 hello 发给页面）：插件、对话推送按它只推给登记过的页面，连接断了按它清掉登记 */
const pages = new Map<string, Page>() // 模块状态：会话，跟着进程或连接一起没
const closers = new Set<(conn: string) => void>() // 模块状态：会话，订阅方自己撤

/**
 * 同一个浏览器开着的页面到这个数就让后台的让出连接。一个页面只开这一条 SSE（对话的实时推送也在上面，server/tasks/push/），
 * 但浏览器对同一地址最多 6 条 HTTP/1.1 连接、所有标签页共用：开到第 6 个标签页，普通请求就全在排队，整个面板卡死。
 * 留一条给普通请求。按 User-Agent 分浏览器：电脑上开着几个后台标签页时手机再打开面板，不能让电脑那几个全让出去，
 * 否则电脑上就收不到系统通知了。两台电脑用同一版浏览器时会算到一起，多让几个后台页面，切回去就连上
 */
const PAGES_FULL = 5
/**
 * 一个页面最多攒多少条没收下的信号。页面被浏览器冻住、网络断在半路时服务端这头看着还连着，一直攒下去是白占内存；
 * 到了就断开，浏览器会自己重连，各订阅方照「断开过」补取
 */
const QUEUE_MAX = 1000

/**
 * 同一条页面事件流上的其他推送源（任务列表和顶层对话的 live，见 server/tasks/page-feed.ts）。
 * 页面连上时依次调用每个推送源，返回值在断开时调用（停掉它的定时器等）。
 */
export type PageFeed = (send: (event: string, data: unknown) => Promise<void>) => Promise<() => void>
const feeds: PageFeed[] = []
export function addPageFeed(feed: PageFeed) {
  feeds.push(feed)
}

/**
 * 发给打开着的面板页面，返回发给了几个页面；没有页面时托盘直接打开新的。
 * to 给了就只发给这几条连接（插件推给订阅了某个文件的页面），不在的连接跳过
 */
export function signalPages(s: PageSignal, to?: Iterable<string>) {
  if (!to) {
    for (const p of pages.values()) p.push(s)
    return pages.size
  }
  let n = 0
  for (const id of new Set(to)) {
    const p = pages.get(id)
    if (!p) continue
    p.push(s)
    n++
  }
  return n
}

/** 告诉所有打开的页面：这一类数据变了，重新取（shared/live/changed.ts 登记了有哪几类） */
export const resourceChanged = (what: ChangedResource, keys?: string[]) =>
  signalPages(keys ? { type: 'changed', what, keys } : { type: 'changed', what })

/**
 * 直接往一个页面的连接上写一条，页面收下了才返回：大包（对话的实时推送）用它，调用方等它返回再算下一包，
 * 页面收得慢时不会越攒越多。连接不在了就什么都不做
 */
export const sendPage = (conn: string, event: string, data: unknown) =>
  pages.get(conn)?.send(event, data) ?? Promise.resolve()

/** 这条连接还在不在 */
export const pageOpen = (conn: string) => pages.has(conn)

/** 连接断开时回调（插件清掉这个页面的订阅）；返回撤掉回调的函数 */
export function onPageClose(fn: (conn: string) => void) {
  closers.add(fn)
  return () => {
    closers.delete(fn)
  }
}

/** 每个面板页面连一条（SSE），托盘有事时推过去 */
export const pageEventsApi = () =>
  new Hono().get('/events', (c) => {
    // 经过 cloudflared / nginx 时不要缓冲，事件要马上到页面
    c.header('Cache-Control', 'no-cache, no-transform')
    c.header('X-Accel-Buffering', 'no')
    return streamSSE(c, async (stream) => {
      const queue: PageSignal[] = []
      let wake: (() => void) | undefined
      const push = (s: PageSignal) => {
        queue.push(s)
        if (queue.length > QUEUE_MAX) stream.abort()
        else wake?.()
      }
      const send = (event: string, data: unknown) => stream.writeSSE({ event, data: JSON.stringify(data) })
      let closed = false
      let detach: (() => void)[] = []
      const conn = randomUUID()
      const stop = () => {
        for (const d of detach.splice(0)) d()
        if (!pages.delete(conn)) return
        // 只在第一次删掉时通知：onAbort 和循环结束都会走到这里
        for (const fn of closers) {
          try {
            fn(conn)
          } catch {
            // 一个订阅方出错不影响别的
          }
        }
      }
      const browser = c.req.header('user-agent') ?? ''
      pages.set(conn, { push, send, browser })
      stream.onAbort(() => {
        closed = true
        stop()
        wake?.()
      })
      // 连接 id 随 hello 发给页面：EventSource 断线重连会拿到新 id，页面据此重新订阅
      await stream.writeSSE({ event: 'hello', data: JSON.stringify({ conn }) })
      const same = [...pages].filter(([, p]) => p.browser === browser).map(([id]) => id)
      if (same.length >= PAGES_FULL) signalPages({ type: 'yield', keep: conn }, same)
      detach = await Promise.all(feeds.map((f) => f(send)))
      // 推送源接上之前页面就关了：onAbort 已经跑过，这里补上收尾
      if (closed) stop()
      while (!closed) {
        if (!queue.length) {
          // 没事时 15 秒发一次心跳，免得连接被当成空闲断掉
          await new Promise<void>((r) => {
            const timer = setTimeout(r, 15_000)
            wake = () => {
              clearTimeout(timer)
              r()
            }
          })
          wake = undefined
        }
        if (closed) break
        if (queue.length)
          for (const s of queue.splice(0)) await stream.writeSSE({ event: s.type, data: JSON.stringify(s) })
        else await stream.writeSSE({ event: 'ping', data: '' })
      }
      stop()
    })
  })

/** 解析托盘写进服务输入的一行命令：「focus <mark> [settings]」「update」 */
export function parseTrayCommand(line: string) {
  const [cmd, ...args] = line.trim().split(/\s+/)
  if (cmd === 'focus' && /^[\w-]{1,40}$/.test(args[0] ?? ''))
    return { cmd: 'focus' as const, mark: args[0], view: args[1] === 'settings' ? ('settings' as const) : undefined }
  if (cmd === 'update') return { cmd: 'update' as const }
  return undefined
}
