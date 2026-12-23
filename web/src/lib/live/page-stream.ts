/**
 * 页面事件流 /api/app/events 的唯一一条连接（服务端 server/page-events.ts）：托盘信号、Agent 的界面操作、
 * 任务列表和 live 的推送、打开着的对话的实时推送（task-watch.ts）都走它。浏览器对同一地址最多 6 条 HTTP/1.1 连接、
 * 所有标签页共用，一个页面多占一条，多开两三个标签页普通请求就全在排队，所以这里按引用计数共用一条，
 * 别处不许再 new EventSource（scripts/rules-check.mjs 第 25 条）。
 *
 * 每页一条还是会有开满的时候：页面太多时服务端发 `yield`，在后台的页面关掉自己这条，切回前台马上连回来，
 * 对订阅方来说和断线重连一样（onReconnect 里补取）。被浏览器休眠的标签页（Edge 的睡眠标签页、手机上的后台页）
 * 收不到 yield，连接却一直占着，攒够几个新开的标签页照样卡死，所以休眠之前就先关掉，醒来再连。
 */
type Handler = (e: MessageEvent) => void

/** 服务端回了错误状态（代理后面的服务在重启）时浏览器不再自己重连，隔这么久由这里重开；和浏览器自己的重连间隔差不多 */
const REOPEN_MS = 3000

let es: EventSource | null = null // 模块状态：运行时，第一个订阅时开、最后一个撤掉时关
let users = 0 // 模块状态：运行时，订阅方的个数
/** 服务端给这条连接的 id（hello 里带的）：断线重连后换新的，插件和对话推送按它登记 */
let conn = '' // 模块状态：运行时，跟着这条连接，断开就清空，重连时 hello 换新的
/** 断开过、还没重连上：重连上时要让订阅方补取 */
let lost = false // 模块状态：运行时，跟着这条连接
/** 在后台让出了连接，等切回前台（休眠让出的等醒来） */
let away = false // 模块状态：运行时，连回来时清掉
let reopen: ReturnType<typeof setTimeout> | undefined // 模块状态：运行时，重开连接的定时器
/** 事件名 → 订阅方。连接会换（让出、重开），订阅记在这里，换了连接照样收得到 */
const handlers = new Map<string, Set<Handler>>() // 模块状态：运行时，订阅方自己撤
const connSubs = new Set<(conn: string) => void>() // 模块状态：运行时，订阅方自己撤
const reconnectSubs = new Set<() => void>() // 模块状态：运行时，订阅方自己撤

/** 一个订阅方出错不影响别的，也不能让事件流的处理断掉 */
function each<A extends unknown[]>(fns: Iterable<(...args: A) => void> | undefined, ...args: A) {
  for (const fn of [...(fns ?? [])])
    try {
      fn(...args)
    } catch (err) {
      console.error(err)
    }
}

const fire = (e: Event) => each(handlers.get(e.type), e as MessageEvent)

function connect() {
  clearTimeout(reopen)
  const source = new EventSource('/api/app/events')
  es = source
  // 关掉的旧连接可能还有事件在路上，不认
  const on = (event: string, fn: (e: MessageEvent) => void) =>
    source.addEventListener(event, (e) => es === source && fn(e as MessageEvent))
  on('error', () => {
    conn = ''
    lost = true
    if (source.readyState === EventSource.CLOSED) restart(source)
  })
  on('open', () => {
    if (!lost) return
    lost = false
    each(reconnectSubs)
  })
  on('hello', (e) => {
    try {
      conn = String((JSON.parse(e.data || '{}') as { conn?: string }).conn ?? '')
    } catch {
      conn = ''
    }
    if (conn) each(connSubs, conn)
  })
  on('yield', (e) => {
    // 刚连上的那个就算在后台也留着，托盘切页面、系统通知总得有一个页面收得到
    if (document.hidden && (JSON.parse(e.data) as { keep: string }).keep !== conn) giveWay(source)
  })
  for (const event of handlers.keys()) source.addEventListener(event, fire)
  document.addEventListener('freeze', onFreeze)
}

/** 这条连接已经不能用了：过一会儿重开一条 */
function restart(source: EventSource) {
  source.close()
  conn = ''
  lost = true
  clearTimeout(reopen)
  reopen = setTimeout(() => es === source && connect(), REOPEN_MS)
}

function giveWay(source: EventSource) {
  source.close()
  es = null
  conn = ''
  lost = true
  away = true
  document.addEventListener('visibilitychange', comeBack)
}

/** 休眠是暂时的（没切回来也可能醒）：醒来就连，不等切回前台，通知还要它收 */
function onFreeze() {
  if (!es) return
  giveWay(es)
  document.addEventListener('resume', comeBackNow)
}

function comeBack() {
  if (!document.hidden) comeBackNow()
}

function comeBackNow() {
  stay()
  if (users) connect()
}

function stay() {
  away = false
  document.removeEventListener('visibilitychange', comeBack)
  document.removeEventListener('resume', comeBackNow)
}

/** 当前连接的 id；还没连上是空串 */
export const pageConn = () => conn

/**
 * 每次连上（含断线重连）回调一次，参数是新的连接 id；已经连着时马上回调一次。
 * 订阅了推送的（插件盯着打开的文件）在这里重新登记：重连前的订阅服务端已经随旧连接清掉了
 */
export function onPageConn(fn: (conn: string) => void) {
  connSubs.add(fn)
  if (conn) fn(conn)
  return () => {
    connSubs.delete(fn)
  }
}

/**
 * 服务端说没有这条连接（面板重启过、断在半路而浏览器还没发现）：别等浏览器自己发现，重开一条。
 * dead 已经不是现在这条就不用管
 */
export function pageConnGone(dead: string) {
  if (es && conn && dead === conn) restart(es)
}

/** 订阅页面事件流；close 撤掉这次加的监听，最后一个订阅撤掉时关闭连接 */
export function openPageStream() {
  users++
  // 在后台让出了连接的，等切回前台再连
  if (!es && !away) connect()
  const offs: (() => void)[] = []
  let closed = false
  return {
    on(event: string, fn: Handler) {
      let set = handlers.get(event)
      if (!set) {
        handlers.set(event, (set = new Set()))
        es?.addEventListener(event, fire)
      }
      // 包一层：同一个函数订阅两次也各算各的，撤一次只撤自己这份
      const h: Handler = (e) => fn(e)
      set.add(h)
      offs.push(() => {
        set.delete(h)
        if (set.size || handlers.get(event) !== set) return
        handlers.delete(event)
        es?.removeEventListener(event, fire)
      })
    },
    /** 断开（断线、在后台让出）后重新连上时调：断开期间的推送已经丢了，订阅方自己补取一次 */
    onReconnect(fn: () => void) {
      const h = () => fn()
      reconnectSubs.add(h)
      offs.push(() => reconnectSubs.delete(h))
    },
    close() {
      if (closed) return
      closed = true
      for (const off of offs.splice(0)) off()
      if (--users) return
      es?.close()
      es = null
      conn = ''
      lost = false
      clearTimeout(reopen)
      stay()
      document.removeEventListener('freeze', onFreeze)
    },
  }
}

/**
 * 订阅一种事件，数据按 JSON 解好再给；返回撤掉订阅的函数。
 * 断线后重连上时调 onReconnect：断开期间的推送已经丢了，订阅方自己补取一次。
 * 没有 EventSource 的环境（单测）什么都不做
 */
export function subscribePage<T>(event: string, onData: (data: T) => void, onReconnect?: () => void) {
  if (typeof EventSource === 'undefined') return () => {}
  const stream = openPageStream()
  stream.on(event, (e) => {
    let data: T
    try {
      data = JSON.parse(e.data) as T
    } catch {
      // 坏的一条推送不影响下一条
      return
    }
    onData(data)
  })
  if (onReconnect) stream.onReconnect(onReconnect)
  return () => stream.close()
}
