import { randomUUID } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { McpResult, McpTool } from '../sdk.ts'
import { createElicit, type ElicitChannel, type ElicitResult } from './elicit.ts'
import { mcpDispatch, mcpText, type RpcMessage } from './rpc.ts'

/**
 * 插件对面板外的 Agent 开放的 MCP 入口（Streamable HTTP，ADR 0098）：插件在自己的本机端口上挂它，
 * 终端里的 Claude Code、Codex 等用同一个地址、带插件发的接入凭据连进来。
 *
 * 和面板每轮的插件会话（../mcp.ts）的差别：
 * - 会话不跟着面板的一轮对话走：initialize 时由插件认出「谁」（identify），发 Mcp-Session-Id，空闲久了作废，客户端重新握手；
 * - 只用 Node 自带的 http（插件可能在面板进程外单独跑这个入口，见 gpt-image 的独立主机）；
 * - 请求带 progressToken 且接受 text/event-stream 时用事件流回：中途推进度、定期写心跳，最后一条是结果。
 *
 * 安全照 EmmyLua 自带 MCP 的做法：只认本机 Host（防 DNS 重绑定），有 Origin 就必须是本机或浏览器扩展（网页发不进来）。
 */

export interface EndpointClient {
  /** 插件认出来的调用方标识（例如接入凭据对应的 key） */
  id: string
  /** 给人看的名字 */
  name: string
  /** 插件自己要记的握手信息（例如客户端的工作目录），会话里一直带着 */
  meta?: Record<string, string>
}

/** 每次请求的头和 params._meta：同一个 MCP 会话里每次的目录、会话号可能不一样（Codex 几个会话共用一个进程） */
export interface EndpointRequest {
  headers: IncomingMessage['headers']
  meta: Record<string, unknown>
  /** 这次是什么请求（tools/list、tools/call……）：tools 也用来按名字找工具，清单建起来慢的可以分开给 */
  method?: string
}

/** 客户端握手时报的：谁、支持什么 */
export interface ClientHello {
  clientInfo?: { name?: string; version?: string }
  capabilities?: Record<string, unknown>
}

/** 会话没了（断开、空闲、面板退出）时中止用的原因：和用户取消（普通 Error）分得开，作业要不要停就看它 */
export class SessionEndError extends Error {}

export interface EndpointCallCtx extends EndpointRequest {
  client: EndpointClient
  callId: string
  signal: AbortSignal
  /** 推一条进度（客户端带了 progressToken 才会真的发出去） */
  progress: (text: string, percent?: number) => void
  /** 在客户端那边弹窗问用户。客户端没声明 elicitation、或这次不是事件流时没有这个函数。signal 中止就把窗口收掉 */
  elicit?: (message: string, o: { timeoutMs: number; signal?: AbortSignal }) => Promise<ElicitResult>
}

export interface McpHttpOptions {
  serverInfo: { name: string; version: string }
  /** 认出调用方：返回 client 或拒绝原因（原样回给客户端，写清怎么办）。每个请求都会再认一次，hello 用握手时记下的 */
  identify: (
    headers: IncomingMessage['headers'],
    hello?: ClientHello,
  ) => { client: EndpointClient } | { error: string; status?: number }
  instructions?: (client: EndpointClient, req: EndpointRequest) => string | undefined | Promise<string | undefined>
  tools: (client: EndpointClient, req: EndpointRequest) => McpTool[] | Promise<McpTool[]>
  call: (tool: McpTool, args: Record<string, unknown>, ctx: EndpointCallCtx) => Promise<McpResult>
  /** 新的工具调用先问一下能不能接（例如主机正在交接）：返回原因时回 503，客户端稍后重试 */
  busy?: () => string | undefined
  /** 会话空闲多久作废，默认 30 分钟 */
  idleMs?: number
  /** 事件流心跳间隔，默认 15 秒 */
  heartbeatMs?: number
  onSession?: (what: 'open' | 'close', client: EndpointClient) => void
  /**
   * 接受事件流的 tools/call 一律用事件流回（要弹窗就必须开）；默认 progress，只有带 progressToken 才用。
   * always 时事件流断了会用 SessionEndError 中止这次调用；progress 照旧不中止，由插件自己决定任务要不要接着跑
   */
  stream?: 'always' | 'progress'
  /** 工具名不在清单里时回什么；不写照旧「没有这个工具」 */
  missing?: (name: string, args: Record<string, unknown>, ctx: EndpointCallCtx) => Promise<McpResult | undefined>
  /** tools/list 结果里带的 _meta */
  listMeta?: (
    client: EndpointClient,
    req: EndpointRequest,
  ) => Record<string, unknown> | undefined | Promise<Record<string, unknown> | undefined>
  /** none：有 Origin 头就拒绝（只给程序连的入口）；默认 local，放行本机网页和浏览器扩展 */
  origin?: 'none' | 'local'
}

interface Session {
  id: string
  client: EndpointClient
  hello: ClientHello
  lastSeen: number
  running: Map<string, AbortController>
  /** 开着的事件流上的弹窗：用户点了以后，回答是另一个 POST 送来的 */
  asks: Set<ElicitChannel>
}

/** 用事件流回的调用才有的那几样 */
interface CallIo {
  ctl: AbortController
  progress: EndpointCallCtx['progress']
  elicit?: EndpointCallCtx['elicit']
}

const LOCAL_HOSTS: readonly string[] = ['127.0.0.1', 'localhost', '[::1]', '::1']

/** Host 头只认本机名；Origin 有就必须是本机网页或浏览器扩展 */
export function localRequestProblem(headers: IncomingMessage['headers']): string {
  const host = String(headers.host ?? '')
    .replace(/:\d+$/, '')
    .toLowerCase()
  if (!LOCAL_HOSTS.includes(host)) return '只接受本机地址（127.0.0.1 / localhost）的请求'
  const origin = headers.origin
  if (origin && origin !== 'null') {
    try {
      const u = new URL(String(origin))
      if (!/^(chrome|moz)-extension:$/.test(u.protocol) && !LOCAL_HOSTS.includes(u.hostname.toLowerCase()))
        return '不接受网页发来的请求'
    } catch {
      return '不接受网页发来的请求'
    }
  }
  return ''
}

async function readBody(req: IncomingMessage, max = 16 * 1024 * 1024): Promise<string> {
  const chunks: Buffer[] = []
  let n = 0
  for await (const c of req) {
    n += (c as Buffer).length
    if (n > max) throw new Error('请求太大')
    chunks.push(c as Buffer)
  }
  return Buffer.concat(chunks).toString('utf8')
}

const json = (res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) => {
  res.writeHead(status, { 'content-type': 'application/json', ...headers })
  res.end(JSON.stringify(body))
}

const rpcError = (id: unknown, code: number, message: string) => ({
  jsonrpc: '2.0',
  id: id ?? null,
  error: { code, message },
})

export function createMcpHttpEndpoint(o: McpHttpOptions) {
  const sessions = new Map<string, Session>()
  const idleMs = o.idleMs ?? 30 * 60_000
  const heartbeatMs = o.heartbeatMs ?? 15_000

  const end = (id: string) => {
    const s = sessions.get(id)
    if (!s) return
    sessions.delete(id)
    for (const c of s.running.values()) c.abort(new SessionEndError('会话已结束'))
    o.onSession?.('close', s.client)
  }
  // 空闲会话定期清掉：客户端再来时回 404，按协议重新握手
  const sweep = setInterval(() => {
    const now = Date.now()
    for (const s of sessions.values()) if (!s.running.size && now - s.lastSeen > idleMs) end(s.id)
  }, 60_000)
  sweep.unref?.()

  async function dispatch(s: Session, msg: RpcMessage, headers: IncomingMessage['headers'], io?: CallIo) {
    const req: EndpointRequest = { headers, meta: msg?.params?._meta ?? {}, method: msg?.method }
    const ctl = io?.ctl ?? new AbortController()
    const running = msg?.method === 'tools/call' && msg.id !== undefined && msg.id !== null
    // 一收到就登记，不等找到工具：列工具要问各个插件，可能好几秒，这段时间里来的取消也要认
    if (running) s.running.set(String(msg.id), ctl)
    const run = async <T>(callId: string, fn: (ctx: EndpointCallCtx) => Promise<T>): Promise<T | McpResult> => {
      try {
        if (ctl.signal.aborted) throw ctl.signal.reason
        return await fn({
          ...req,
          client: s.client,
          callId,
          signal: ctl.signal,
          progress: io?.progress ?? (() => {}),
          ...(io?.elicit && { elicit: io.elicit }),
        })
      } catch (e) {
        return mcpText((e as Error).message, true)
      }
    }
    try {
      return await mcpDispatch(msg, {
        serverInfo: o.serverInfo,
        instructions: msg?.method === 'initialize' ? await o.instructions?.(s.client, req) : undefined,
        list: () => o.tools(s.client, req),
        listMeta: () => o.listMeta?.(s.client, req),
        cancel: (id, reason) => s.running.get(id)?.abort(new Error(reason)),
        call: (tool, args, callId) => run(callId, (ctx) => o.call(tool, args, ctx)),
        missing: async (name, args, callId) => o.missing && run(callId, (ctx) => o.missing!(name, args, ctx)),
      })
    } catch (e) {
      // 列工具、取说明时出的错：工具还没开始执行，照实回错误；让请求断掉的话，对面分不清做没做
      return msg?.id === undefined || msg.id === null ? undefined : rpcError(msg.id, -32603, (e as Error).message)
    } finally {
      if (running) {
        s.running.delete(String(msg.id))
        s.lastSeen = Date.now()
      }
    }
  }

  /** 一次 tools/call 用事件流回：进度、弹窗、心跳、最后的结果 */
  async function streamCall(
    res: ServerResponse,
    s: Session,
    msg: RpcMessage,
    headers: IncomingMessage['headers'],
    sessionHeader: Record<string, string>,
  ) {
    const token = msg.params?._meta?.progressToken
    const ctl = new AbortController()
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', ...sessionHeader })
    // 马上送出去：转接程序看到响应头就知道这次调用已经登记，之后再转取消才不会抢在前面
    res.flushHeaders()
    const write = (text: string) => void (!res.writableEnded && !res.destroyed && res.write(text))
    const send = (m: unknown) => write(`event: message\ndata: ${JSON.stringify(m)}\n\n`)
    const beat = setInterval(() => write(': keepalive\n\n'), heartbeatMs)
    const asks = s.hello.capabilities?.elicitation ? createElicit(send) : undefined
    if (asks) s.asks.add(asks)
    // 取消了、会话没了：还开着的窗口收掉，按没同意算
    ctl.signal.addEventListener('abort', () => asks?.close(), { once: true })
    const gone = () => {
      if (res.writableFinished) return
      asks?.close()
      if (o.stream === 'always') ctl.abort(new SessionEndError('连接断了'))
    }
    // 还没开始连接就没了的不会再有 close 事件
    if (res.destroyed) gone()
    else res.on('close', gone)
    let n = 0
    try {
      const out = await dispatch(s, msg, headers, {
        ctl,
        progress: (text, percent) => {
          if (token === undefined) return
          n++
          send({
            jsonrpc: '2.0',
            method: 'notifications/progress',
            params: {
              progressToken: token,
              progress: percent ?? n,
              ...(percent != null && { total: 100 }),
              message: text,
            },
          })
        },
        ...(asks && { elicit: (message, x) => asks.ask(message, x.timeoutMs, x.signal) }),
      })
      asks?.close()
      if (out) send(out)
    } finally {
      clearInterval(beat)
      if (asks) s.asks.delete(asks)
      res.end()
    }
  }

  async function handle(req: IncomingMessage, res: ServerResponse) {
    const bad =
      o.origin === 'none' && req.headers.origin !== undefined
        ? '不接受网页发来的请求'
        : localRequestProblem(req.headers)
    if (bad) return json(res, 403, rpcError(null, -32000, bad))
    const sid = String(req.headers['mcp-session-id'] ?? '')
    if (req.method === 'DELETE') {
      const old = sessions.get(sid)
      const who = o.identify(req.headers, old?.hello)
      if ('error' in who) return json(res, who.status ?? 401, rpcError(null, -32001, who.error))
      // 别人的会话和没有一样回，不告诉它存不存在
      if (old?.client.id !== who.client.id) return json(res, 404, rpcError(null, -32001, '没有这个会话'))
      end(sid)
      res.writeHead(200).end()
      return
    }
    // 不主动推服务端消息：GET 打开事件流按协议回 405
    if (req.method !== 'POST') {
      res.writeHead(405, { allow: 'POST, DELETE' }).end()
      return
    }
    let body: any
    try {
      body = JSON.parse(await readBody(req))
    } catch (e) {
      return json(res, 400, rpcError(null, -32700, `请求不是合法的 JSON：${(e as Error).message}`))
    }
    const all: RpcMessage[] = Array.isArray(body) ? body : [body]
    const isAnswer = (m: RpcMessage) => !m?.method && m?.id !== undefined && m.id !== null
    const msgs = all.filter((m) => !isAnswer(m))
    const init = msgs.find((m) => m?.method === 'initialize')
    let s: Session | undefined
    if (init) {
      const hello: ClientHello = { clientInfo: init.params?.clientInfo, capabilities: init.params?.capabilities }
      const who = o.identify(req.headers, hello)
      if ('error' in who) return json(res, who.status ?? 401, rpcError(init.id, -32001, who.error))
      s = { id: randomUUID(), client: who.client, hello, lastSeen: Date.now(), running: new Map(), asks: new Set() }
      sessions.set(s.id, s)
      o.onSession?.('open', s.client)
    } else {
      if (!sid) return json(res, 400, rpcError(msgs[0]?.id, -32000, '缺少 Mcp-Session-Id：先 initialize'))
      s = sessions.get(sid)
      // 会话过期或服务重启过：按协议回 404，客户端重新 initialize
      if (!s) return json(res, 404, rpcError(msgs[0]?.id, -32001, '会话已过期，请重新连接（initialize）'))
      // 凭据被撤销后，已经握过手的会话也不再放行
      const who = o.identify(req.headers, s.hello)
      if ('error' in who) {
        end(s.id)
        return json(res, who.status ?? 401, rpcError(msgs[0]?.id, -32001, who.error))
      }
      if (who.client.id !== s.client.id)
        return json(res, 404, rpcError(msgs[0]?.id, -32001, '会话已过期，请重新连接（initialize）'))
    }
    s.lastSeen = Date.now()
    // 弹窗的回答：没人认领的是迟到的（到点已经收了窗口），当没看见
    for (const m of all.filter(isAnswer)) for (const a of s.asks) if (a.settle(m)) break
    const header = { 'mcp-session-id': s.id }
    const call = msgs.length === 1 && msgs[0]?.method === 'tools/call' ? msgs[0] : undefined
    if (call) {
      const why = o.busy?.()
      if (why) return json(res, 503, rpcError(call.id, -32002, why), { ...header, 'retry-after': '3' })
      const wantsStream = /text\/event-stream/.test(String(req.headers.accept ?? ''))
      if (wantsStream && (o.stream === 'always' || call.params?._meta?.progressToken !== undefined))
        return streamCall(res, s, call, req.headers, header)
    }
    const out = (await Promise.all(msgs.map((m) => dispatch(s!, m, req.headers)))).filter(Boolean)
    if (!out.length) {
      res.writeHead(202, header).end()
      return
    }
    json(res, 200, Array.isArray(body) ? out : out[0], header)
  }

  return {
    handle,
    /** 现在连着的调用方（每个会话一项，同一调用方可能开了几个会话） */
    sessions: () => [...sessions.values()].map((s) => ({ id: s.id, client: s.client, running: s.running.size })),
    /** 这个调用方的会话全部作废（撤销接入时） */
    drop: (clientId: string) => {
      for (const s of [...sessions.values()]) if (s.client.id === clientId) end(s.id)
    },
    /** 正在执行的调用数 */
    running: () => [...sessions.values()].reduce((n, s) => n + s.running.size, 0),
    close: () => {
      clearInterval(sweep)
      for (const id of [...sessions.keys()]) end(id)
    },
  }
}

export type McpHttpEndpoint = ReturnType<typeof createMcpHttpEndpoint>
