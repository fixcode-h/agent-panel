import { randomUUID } from 'node:crypto'
import http from 'node:http'
import { createInterface } from 'node:readline'
import type { Readable, Writable } from 'node:stream'
import type { RpcMessage } from './rpc.ts'

/**
 * stdio 转 HTTP 的转接程序里和业务无关的那部分（ADR 0098、0114）：CLI 拉起它，它把 JSON-RPC 转给本机端口上的 MCP 入口。
 * 面板的 mount/bridge.mjs 和 GPT 生图的独立主机共用。只用 Node 自带模块，Node 18 能跑。
 *
 * 最要紧的是「一次调用最多执行一次」：只有确定没送到的才重发（连接没建起来、404 会话过期、503 还没接），
 * 请求写出去以后断的一律当「做没做完不知道」交给 whenLost（调用方说了做两遍也一样的除外）。连接也不复用：复用到一条对面刚关掉的，
 * 报的是 ECONNRESET，分不清送没送到。
 */
export type RpcReply = { result: unknown } | { error: { code: number; message: string } }

export interface BridgeTarget {
  url: string
  headers: Record<string, string>
}

export interface TargetAsk {
  /** 为哪条消息来问的；自己握手、说再见时没有 */
  msg?: RpcMessage
  /** 这条消息已经等了多少毫秒：要等服务回来的，从总时间里扣 */
  waitedMs: number
  /** 只是要结束会话：没开就算了，别去等、也别去拉起 */
  leaving?: boolean
}

export interface StdioBridgeOptions {
  /** 现在往哪发、带什么头；连不上（没开）返回原因。每次发之前都会问，可以在这里核对对面是不是还是原来那个 */
  target: (ask: TargetAsk) => Promise<BridgeTarget | { down: string }>
  /** 每次请求的头（会话号这种按次变的） */
  perCall?: (msg: RpcMessage, waitedMs: number) => Record<string, string>
  /** 不转发、自己回答的；返回 undefined 就转发。server/discover、ping 已经内置 */
  answer?: (msg: RpcMessage) => Promise<RpcReply | undefined>
  /** 没执行（没送到，或者对面拒绝了）时怎么回，why 是原因 */
  whenDown: (msg: RpcMessage, why: string) => RpcReply
  /** 送到了、结果没收全（连接中途断了）时怎么回；不写照 whenDown。这种不能重发：可能已经做了 */
  whenLost?: (msg: RpcMessage) => RpcReply
  /** 做两遍和做一遍一样的（只是查、只是等结果）：断在半路时重新握手再发，不用回给 Agent 让它重来。不写就都不重发 */
  harmless?: (msg: RpcMessage) => boolean
  /** 对面保证最多隔多久有一次心跳：超过它一个字节都没来就当断了。不写就一直等 */
  silentMs?: number
  /** 对面回 503（正在交接）时最多等多久，默认 10 分钟 */
  busyMs?: number
}

export interface StdioBridge {
  /** 主动发给 CLI 的通知，例如 notifications/tools/list_changed */
  notify: (method: string, params?: unknown) => void
  /** 和对面握手（握过就用现成的），拿它 initialize 的结果 */
  connect: () => Promise<RpcReply | { down: string }>
  /** 自己发一个请求，例如重新拉清单 */
  request: (method: string, params: unknown, timeoutMs: number) => Promise<RpcReply | { down: string }>
  /** 当成 stdin 关了：告诉对面会话结束，然后 done */
  close: () => void
  done: Promise<void>
}

/** 一个 HTTP 请求的结局。分得这么细就是为了知道能不能重发 */
type Got =
  | { how: 'reply'; reply: RpcReply; headers: http.IncomingHttpHeaders }
  /** 对面用 HTTP 状态码拒绝的，没有执行 */
  | { how: 'refused'; status: number; why: string; retryAfter: number }
  /** 连接都没建起来，确定没送到 */
  | { how: 'unsent'; why: string }
  /** 连上以后断的，做没做不知道 */
  | { how: 'lost' }

interface PostOptions {
  headers: Record<string, string>
  silentMs?: number
  timeoutMs?: number
  /** 收到响应头：对面已经接了 */
  onHead?: () => void
  /** 事件流里最后那条结果之前的每一条 */
  onEvent?: (m: RpcMessage) => void
}

const parseJson = (text: string): any => {
  try {
    return JSON.parse(text)
  } catch {
    return undefined // 空的，或者对面不是 MCP（例如网关的错误页）
  }
}

const replyOf = (m: RpcMessage): RpcReply =>
  m.error ? { error: { code: m.error.code ?? -32000, message: m.error.message ?? '' } } : { result: m.result }

/** 事件流一条一条拆出来。结果里常有几兆的截图，找分隔时不从头再扫一遍 */
function eventReader(each: (m: RpcMessage) => void) {
  let buf = ''
  return (chunk: string) => {
    let from = Math.max(0, buf.length - 1)
    buf += chunk
    for (let i: number; (i = buf.indexOf('\n\n', from)) >= 0; from = 0) {
      const data = buf
        .slice(0, i)
        .split('\n')
        .filter((l) => l.startsWith('data: '))
        .map((l) => l.slice(6))
      buf = buf.slice(i + 2)
      const m = data.length ? parseJson(data.join('\n')) : undefined
      if (m) each(m)
    }
  }
}

function post(url: string, body: RpcMessage | undefined, o: PostOptions): Promise<Got> {
  return new Promise((resolve) => {
    const data = body && Buffer.from(JSON.stringify(body))
    let connected = false
    let quiet = 0
    const timers: ReturnType<typeof setInterval>[] = []
    const end = (g: Got) => {
      timers.forEach(clearInterval)
      resolve(g)
    }
    const broken = (why: string) => end(connected ? { how: 'lost' } : { how: 'unsent', why })
    const giveUp = () => {
      broken('没有回应')
      req.destroy()
    }
    const req = http.request(
      url,
      {
        method: data ? 'POST' : 'DELETE',
        agent: false,
        headers: {
          ...(data && {
            'content-type': 'application/json',
            accept: 'application/json, text/event-stream',
            'content-length': data.length,
          }),
          ...o.headers,
        },
      },
      (res) => {
        o.onHead?.()
        const status = res.statusCode ?? 0
        const isLast = (m: RpcMessage) => !m.method && m.id === body?.id
        const events = eventReader((m) =>
          isLast(m) ? end({ how: 'reply', reply: replyOf(m), headers: res.headers }) : o.onEvent?.(m),
        )
        const sse = status === 200 && /text\/event-stream/.test(String(res.headers['content-type'] ?? ''))
        let text = ''
        res.setEncoding('utf8')
        res.on('data', (d: string) => {
          quiet = 0
          if (sse) events(d)
          else text += d
        })
        // 只听 end 的话，对面进程没了会永远等下去：断掉时只有 close
        res.on('close', () => {
          if (sse || !res.complete) return broken('')
          const m = parseJson(text) as RpcMessage | undefined
          if (status >= 200 && status < 300) {
            // 通知和对弹窗的回答没有回包（202），不会有人看这个结果
            return end(m ? { how: 'reply', reply: replyOf(m), headers: res.headers } : { how: 'lost' })
          }
          // 503 是「还没接」；别的 5xx 是执行到一半出的错，做没做不知道
          if (status >= 500 && status !== 503) return end({ how: 'lost' })
          const why = m?.error?.message || `HTTP ${status}`
          end({ how: 'refused', status, why, retryAfter: Number(res.headers['retry-after']) || 3 })
        })
      },
    )
    req.on('socket', (s) => s.once('connect', () => (connected = true)))
    req.on('error', (e) => broken(e.message))
    if (o.timeoutMs) timers.push(setTimeout(giveUp, o.timeoutMs))
    if (o.silentMs) {
      // 数「过了几格都没动静」，不看钟：电脑睡一觉醒来，钟一下走了几个小时，对面其实还好好的
      const step = o.silentMs / 6
      timers.push(setInterval(() => ++quiet >= 6 && giveUp(), step))
    }
    req.end(data)
  })
}

/** 和对面的一次会话 */
interface Link {
  target: BridgeTarget
  sid: string
  init: RpcReply
}

/** CLI 发来、还没回的一次请求 */
interface Flight {
  cancelled: boolean
  /** 正发给谁；onHead 之后才算对面登记上了 */
  link?: Link
  accepted?: Promise<void>
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))
const ownId = () => `ap-${randomUUID()}`
const SHAKE_MS = 10_000
const LEAVE_MS = 1000

export function runStdioBridge(
  o: StdioBridgeOptions,
  io: { in: Readable; out: Writable } = { in: process.stdin, out: process.stdout },
): StdioBridge {
  const flights = new Map<RpcMessage['id'], Flight>()
  /** 对面问过来、CLI 还没答的（弹窗）：答案只还给问的那个会话 */
  const asks = new Map<RpcMessage['id'], { link: Link; flight: Flight }>()
  /** CLI 握手时报的：重新握手照样报一遍，弹不弹得了窗要看它 */
  let cliHello: unknown = { protocolVersion: '2025-03-26', capabilities: {} }
  let current: { key: string; ready: Promise<Link | 'again' | { down: string }> } | undefined

  const write = (m: RpcMessage) => void (!io.out.destroyed && io.out.write(`${JSON.stringify(m)}\n`))
  const notify = (method: string, params?: unknown) => write({ jsonrpc: '2.0', method, ...(params ? { params } : {}) })

  // ---------- 握手 ----------

  const headersOf = (l: Link) => ({ ...l.target.headers, 'mcp-session-id': l.sid })
  /** 只管送到、不看结果的；body 不写是结束会话 */
  const tell = (l: Link, body?: RpcMessage) => post(l.target.url, body, { headers: headersOf(l), timeoutMs: SHAKE_MS })

  async function shake(target: BridgeTarget): Promise<Link | 'again' | { down: string }> {
    const g = await post(
      target.url,
      { jsonrpc: '2.0', id: ownId(), method: 'initialize', params: cliHello },
      { headers: target.headers, timeoutMs: SHAKE_MS },
    )
    // 握手做两遍也没关系，断在哪都重来
    if (g.how === 'unsent' || g.how === 'lost') return 'again'
    if (g.how === 'refused') return { down: g.why }
    if ('error' in g.reply) return { down: g.reply.error.message }
    const link: Link = { target, sid: String(g.headers['mcp-session-id'] ?? ''), init: g.reply }
    void tell(link, { jsonrpc: '2.0', method: 'notifications/initialized' })
    return link
  }

  /** 拿到能用的会话。每次都先问 target：换了地址、换了凭据就重新握手 */
  async function open(ask: () => TargetAsk): Promise<Link | { down: string }> {
    for (let i = 0; i < 3; i++) {
      const t = await o.target(ask())
      if ('down' in t) return t
      const key = JSON.stringify(t)
      if (current?.key !== key) current = { key, ready: shake(t) }
      const mine = current
      const l = await mine.ready
      if (l !== 'again' && !('down' in l)) return l
      if (current === mine) current = undefined
      if (l !== 'again') return l
    }
    return { down: '连上了又断开，握手一直没成功' }
  }

  async function forget(l: Link) {
    const c = current
    if (c && (await c.ready) === l && current === c) current = undefined
  }

  // ---------- 转发 ----------

  /** 对面在这次调用的事件流里发来的：弹窗请求要记住是谁问的 */
  function fromServer(m: RpcMessage, link: Link, flight: Flight) {
    if (m.method === 'notifications/cancelled') asks.delete(m.params?.requestId)
    // 用户已经不要这次调用了：不再弹新窗口、不报进度，收窗口的照转
    else if (flight.cancelled) return
    else if (m.method && m.id !== undefined && m.id !== null) asks.set(m.id, { link, flight })
    write(m)
  }

  /** 这次调用的流没了：它开着的窗口没人收答案了，替对面收掉，不然一直留在屏幕上 */
  function closeAsks(flight: Flight) {
    for (const [id, a] of asks) {
      if (a.flight !== flight) continue
      asks.delete(id)
      notify('notifications/cancelled', { requestId: id, reason: '连接断了' })
    }
  }

  /** 送出去拿结果。undefined：还没发出去用户就不要了 */
  async function deliver(
    msg: RpcMessage,
    flight: Flight,
    timeoutMs?: number,
  ): Promise<RpcReply | { down: string } | { lost: true } | undefined> {
    const since = performance.now()
    const waited = () => Math.round(performance.now() - since)
    for (let tries = 0; ;) {
      const l = await open(() => ({ msg, waitedMs: waited() }))
      // 等面板回来的时候用户按了 Esc：不能等它回来又去执行
      if (flight.cancelled) return undefined
      if ('down' in l) return l
      let head = () => {}
      flight.link = l
      flight.accepted = new Promise((r) => (head = r))
      const g = await post(l.target.url, msg, {
        headers: { ...headersOf(l), ...o.perCall?.(msg, waited()) },
        silentMs: o.silentMs,
        timeoutMs,
        onHead: head,
        onEvent: (m) => fromServer(m, l, flight),
      })
      head()
      flight.link = undefined
      closeAsks(flight)
      if (g.how === 'reply') return g.reply
      if (g.how === 'lost') {
        if (!o.harmless?.(msg) || ++tries >= 3) return { lost: true }
        await forget(l)
        continue
      }
      if (g.how === 'refused' && g.status === 503) {
        if (waited() > (o.busyMs ?? 600_000)) return { down: g.why }
        await sleep(g.retryAfter * 1000)
        continue
      }
      // 会话过期（空闲太久、对面重启过）和没送到的：重新握手再发
      if (g.how === 'refused' && g.status !== 404) return { down: g.why }
      await forget(l)
      if (++tries >= 3) return { down: g.why }
    }
  }

  async function forward(msg: RpcMessage): Promise<RpcReply | undefined> {
    const flight: Flight = { cancelled: false }
    flights.set(msg.id, flight)
    try {
      const r = await deliver(msg, flight)
      // 取消过的不再回：对面已经不等了
      if (!r || flight.cancelled) return undefined
      if ('down' in r) return o.whenDown(msg, r.down)
      if ('lost' in r) return o.whenLost?.(msg) ?? o.whenDown(msg, '连接中途断了')
      return r
    } finally {
      flights.delete(msg.id)
    }
  }

  /** CLI 说不要了 */
  async function cancel(msg: RpcMessage) {
    const f = flights.get(msg.params?.requestId)
    if (!f) return
    f.cancelled = true
    const l = f.link
    if (!l) return
    // 调用和取消走两条连接，取消可能先到、对面还不认识这次调用：等它接了再转（不用事件流回的，结果出来才有响应头，不死等）
    await Promise.race([f.accepted, sleep(1000)])
    if (f.link === l) await tell(l, msg)
  }

  async function own(msg: RpcMessage): Promise<RpcReply | undefined> {
    if (msg.method === 'ping') return { result: {} }
    // Claude Code、Codex 启动时先问这个，收到不支持才发 initialize：要马上回，不能拿它去等面板
    if (msg.method === 'server/discover') return { error: { code: -32601, message: `不支持 ${msg.method}` } }
    if (msg.method === 'initialize' && msg.params) cliHello = msg.params
    return o.answer?.(msg)
  }

  async function handshake(): Promise<RpcReply | { down: string }> {
    const l = await open(() => ({ waitedMs: 0 }))
    return 'down' in l ? l : l.init
  }

  async function onRequest(msg: RpcMessage) {
    let r: RpcReply | undefined
    try {
      r = await own(msg)
      if (!r && msg.method === 'initialize') {
        const h = await handshake()
        r = 'down' in h ? o.whenDown(msg, h.down) : h
      }
      r ??= await forward(msg)
    } catch (e) {
      r = { error: { code: -32603, message: (e as Error).message } }
    }
    if (r) write({ jsonrpc: '2.0', id: msg.id, ...r } as RpcMessage)
  }

  function onMessage(msg: RpcMessage) {
    if (!msg || typeof msg !== 'object') return
    const hasId = msg.id !== undefined && msg.id !== null
    if (msg.method && hasId) return void onRequest(msg)
    // 别的通知（initialized 之类）是说给我们这一头听的，对面有自己的握手
    if (msg.method) return void (msg.method === 'notifications/cancelled' && cancel(msg))
    const a = hasId ? asks.get(msg.id) : undefined
    // 不认识的是迟到的：窗口已经收了，或者问的那个面板已经不在了，不能拿去答给新的
    if (!a) return
    asks.delete(msg.id)
    void tell(a.link, msg)
  }

  // ---------- 收尾 ----------

  let finish = () => {}
  const done = new Promise<void>((r) => (finish = r))
  let leaving = false
  async function leave() {
    const l = await current?.ready
    if (!l || l === 'again' || 'down' in l) return
    const t = await o.target({ waitedMs: 0, leaving: true })
    // 端口上已经不是握手的那一个：没有会话要结束，也不能把凭据发给它
    if ('down' in t || JSON.stringify(t) !== JSON.stringify(l.target)) return
    await tell(l)
  }
  const close = () => {
    if (leaving) return
    leaving = true
    void Promise.race([leave().catch(() => {}), sleep(LEAVE_MS)]).then(() => finish())
  }

  io.out.on('error', close) // CLI 已经没了
  createInterface({ input: io.in })
    .on('line', (line) => {
      const x = line.trim() && parseJson(line)
      if (Array.isArray(x)) x.forEach(onMessage)
      else onMessage(x)
    })
    .on('close', close)

  return {
    notify,
    connect: handshake,
    request: async (method, params, timeoutMs) => {
      const r = await deliver({ jsonrpc: '2.0', id: ownId(), method, params }, { cancelled: false }, timeoutMs)
      return !r || 'lost' in r ? { down: '连接中途断了' } : r
    },
    close,
    done,
  }
}
