import { randomUUID } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { McpResult, McpTool } from '../sdk.ts'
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

export interface EndpointCallCtx {
  client: EndpointClient
  callId: string
  signal: AbortSignal
  /** 推一条进度（客户端带了 progressToken 才会真的发出去） */
  progress: (text: string, percent?: number) => void
}

export interface McpHttpOptions {
  serverInfo: { name: string; version: string }
  /** 认出调用方：返回 client 或拒绝原因（原样回给客户端，写清怎么办） */
  identify: (headers: IncomingMessage['headers']) => { client: EndpointClient } | { error: string; status?: number }
  instructions?: (client: EndpointClient) => string | undefined
  tools: (client: EndpointClient) => McpTool[] | Promise<McpTool[]>
  call: (tool: McpTool, args: Record<string, unknown>, ctx: EndpointCallCtx) => Promise<McpResult>
  /** 新的工具调用先问一下能不能接（例如主机正在交接）：返回原因时回 503，客户端稍后重试 */
  busy?: () => string | undefined
  /** 会话空闲多久作废，默认 30 分钟 */
  idleMs?: number
  /** 事件流心跳间隔，默认 15 秒 */
  heartbeatMs?: number
  onSession?: (what: 'open' | 'close', client: EndpointClient) => void
}

interface Session {
  id: string
  client: EndpointClient
  lastSeen: number
  running: Map<string, AbortController>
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
    for (const c of s.running.values()) c.abort(new Error('会话已结束'))
    o.onSession?.('close', s.client)
  }
  // 空闲会话定期清掉：客户端再来时回 404，按协议重新握手
  const sweep = setInterval(() => {
    const now = Date.now()
    for (const s of sessions.values()) if (!s.running.size && now - s.lastSeen > idleMs) end(s.id)
  }, 60_000)
  sweep.unref?.()

  function dispatch(s: Session, msg: RpcMessage, progress?: (text: string, percent?: number) => void) {
    return mcpDispatch(msg, {
      serverInfo: o.serverInfo,
      instructions: o.instructions?.(s.client),
      list: () => o.tools(s.client),
      cancel: (id, reason) => s.running.get(id)?.abort(new Error(reason)),
      call: async (tool, args, callId) => {
        const ctl = new AbortController()
        s.running.set(callId, ctl)
        try {
          return await o.call(tool, args, {
            client: s.client,
            callId,
            signal: ctl.signal,
            progress: progress ?? (() => {}),
          })
        } catch (e) {
          return mcpText((e as Error).message, true)
        } finally {
          s.running.delete(callId)
          s.lastSeen = Date.now()
        }
      },
    })
  }

  /** 一次 tools/call 用事件流回：进度、心跳、最后的结果 */
  async function streamCall(res: ServerResponse, s: Session, msg: RpcMessage, sessionHeader: Record<string, string>) {
    const token = msg.params?._meta?.progressToken
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', ...sessionHeader })
    const send = (m: unknown) => res.write(`event: message\ndata: ${JSON.stringify(m)}\n\n`)
    const beat = setInterval(() => res.write(': keepalive\n\n'), heartbeatMs)
    let n = 0
    // 客户端断开（CLI 自己的调用超时）：不取消工具，由插件决定任务要不要接着跑
    try {
      const out = await dispatch(s, msg, (text, percent) => {
        if (res.writableEnded) return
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
      })
      if (out && !res.writableEnded) send(out)
    } finally {
      clearInterval(beat)
      res.end()
    }
  }

  async function handle(req: IncomingMessage, res: ServerResponse) {
    const bad = localRequestProblem(req.headers)
    if (bad) return json(res, 403, rpcError(null, -32000, bad))
    const sid = String(req.headers['mcp-session-id'] ?? '')
    if (req.method === 'DELETE') {
      if (sid) end(sid)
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
    const msgs: RpcMessage[] = Array.isArray(body) ? body : [body]
    const init = msgs.find((m) => m?.method === 'initialize')
    let s: Session | undefined
    if (init) {
      const who = o.identify(req.headers)
      if ('error' in who) return json(res, who.status ?? 401, rpcError(init.id, -32001, who.error))
      s = { id: randomUUID(), client: who.client, lastSeen: Date.now(), running: new Map() }
      sessions.set(s.id, s)
      o.onSession?.('open', s.client)
    } else {
      if (!sid) return json(res, 400, rpcError(msgs[0]?.id, -32000, '缺少 Mcp-Session-Id：先 initialize'))
      s = sessions.get(sid)
      // 会话过期或服务重启过：按协议回 404，客户端重新 initialize
      if (!s) return json(res, 404, rpcError(msgs[0]?.id, -32001, '会话已过期，请重新连接（initialize）'))
      // 凭据被撤销后，已经握过手的会话也不再放行
      const who = o.identify(req.headers)
      if ('error' in who) {
        end(s.id)
        return json(res, who.status ?? 401, rpcError(msgs[0]?.id, -32001, who.error))
      }
    }
    s.lastSeen = Date.now()
    const header = { 'mcp-session-id': s.id }
    const call = msgs.length === 1 && msgs[0]?.method === 'tools/call' ? msgs[0] : undefined
    if (call) {
      const why = o.busy?.()
      if (why) return json(res, 503, rpcError(call.id, -32002, why), { ...header, 'retry-after': '3' })
      const wantsStream = /text\/event-stream/.test(String(req.headers.accept ?? ''))
      if (wantsStream && call.params?._meta?.progressToken !== undefined) return streamCall(res, s, call, header)
    }
    const out = (await Promise.all(msgs.map((m) => dispatch(s!, m)))).filter(Boolean)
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
