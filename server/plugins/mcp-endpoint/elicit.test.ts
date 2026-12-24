import assert from 'node:assert/strict'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import test from 'node:test'
import type { McpTool } from '../sdk.ts'
import type { ElicitResult } from './elicit.ts'
import { createMcpHttpEndpoint, SessionEndError, type EndpointCallCtx } from './http.ts'
import { mcpText, type RpcMessage } from './rpc.ts'

/** 起真的 HTTP：工具做什么由每条用例给，x-key 是谁 */
async function setup(call: (ctx: EndpointCallCtx, args: any) => Promise<string>) {
  const tool: McpTool = {
    name: 'ask',
    description: '',
    inputSchema: { type: 'object', properties: {} },
    call: async () => mcpText('unused'),
  }
  const ep = createMcpHttpEndpoint({
    serverInfo: { name: 't', version: '1' },
    identify: (h) =>
      h['x-key'] ? { client: { id: String(h['x-key']), name: '' } } : { error: '没有接入凭据', status: 401 },
    tools: () => [tool],
    stream: 'always',
    origin: 'none',
    call: async (_t, args, ctx) => mcpText(await call(ctx, args)),
  })
  const srv = http.createServer((req, res) => void ep.handle(req, res))
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r))
  const url = `http://127.0.0.1:${(srv.address() as AddressInfo).port}/mcp`
  const send = (body: unknown, headers: Record<string, string> = {}, method = 'POST') =>
    fetch(url, {
      method,
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        'x-key': 'k1',
        ...headers,
      },
      ...(body ? { body: JSON.stringify({ jsonrpc: '2.0', ...(body as object) }) } : {}),
    })
  const init = await send({ id: 1, method: 'initialize', params: { capabilities: { elicitation: {} } } })
  const sid = { 'mcp-session-id': init.headers.get('mcp-session-id')! }
  /** 调一次工具，一条一条读事件流 */
  const start = async (args: object = {}, abort?: AbortSignal) => {
    const r = await fetch(url, {
      method: 'POST',
      signal: abort,
      headers: { 'content-type': 'application/json', accept: 'text/event-stream', 'x-key': 'k1', ...sid },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: { name: 'ask', arguments: args },
      }),
    })
    const events: RpcMessage[] = []
    const reader = r.body!.pipeThrough(new TextDecoderStream()).getReader()
    let buf = ''
    const next = async (): Promise<RpcMessage | undefined> => {
      for (;;) {
        const i = buf.indexOf('\n\n')
        if (i >= 0) {
          const line = buf
            .slice(0, i)
            .split('\n')
            .find((l) => l.startsWith('data: '))
          buf = buf.slice(i + 2)
          if (!line) continue
          events.push(JSON.parse(line.slice(6)))
          return events.at(-1)
        }
        const { value, done } = await reader.read()
        if (done) return undefined
        buf += value
      }
    }
    return { next, events }
  }
  return { ep, send, sid, start, close: () => (ep.close(), srv.closeAllConnections(), srv.close()) }
}

const asText = (m: RpcMessage | undefined) => m?.result.content[0].text as string

test('弹窗：点了同意、拒绝拿到对应的结果；到点叫客户端收窗口，之后再答不算；没带 progressToken 就不发进度', async () => {
  const t = await setup(async (ctx, a) => {
    ctx.progress('在做')
    const r: ElicitResult = await ctx.elicit!('可以吗', { timeoutMs: a.ms ?? 5000 })
    return JSON.stringify(r)
  })
  try {
    for (const action of ['accept', 'decline', 'cancel']) {
      const c = await t.start()
      const ask = (await c.next())!
      assert.equal(ask.method, 'elicitation/create', '第一条就是弹窗：进度没有令牌，不该发出来')
      const r = await t.send({ id: ask.id, result: { action } }, t.sid)
      assert.equal(r.status, 202)
      assert.equal(JSON.parse(asText(await c.next())).how, action)
    }
    const c = await t.start({ ms: 50 })
    const ask = (await c.next())!
    const gone = (await c.next())!
    assert.equal(gone.method, 'notifications/cancelled')
    assert.equal(gone.params.requestId, ask.id)
    assert.deepEqual(JSON.parse(asText(await c.next())), { how: 'timeout' })
    const late = await t.send({ id: ask.id, result: { action: 'accept' } }, t.sid)
    assert.equal(late.status, 202)
    // 客户端回错误 = 它不会弹：和 0 毫秒自己回 cancel 一样，入口据此判断「弹不出来」
    const e = await t.start()
    await t.send({ id: (await e.next())!.id, error: { code: -32601, message: 'no' } }, t.sid)
    assert.deepEqual(JSON.parse(asText(await e.next())), { how: 'cancel', ms: 0 })
  } finally {
    t.close()
  }
})

test('连接断了：弹窗按没同意，调用用 SessionEndError 中止；用户取消的原因是普通 Error，列工具时来的取消也认', async () => {
  let over: (x: unknown) => void = () => {}
  const t = await setup(async (ctx) => {
    const r = await ctx.elicit!('可以吗', { timeoutMs: 5000 })
    over({ r, end: ctx.signal.reason instanceof SessionEndError })
    return ''
  })
  try {
    const seen = () => new Promise((r) => (over = r))
    let p = seen()
    const ac = new AbortController()
    const c = await t.start({}, ac.signal)
    await c.next()
    ac.abort()
    assert.deepEqual(await p, { r: { how: 'gone' }, end: true })

    p = seen()
    const d = await t.start()
    await d.next()
    await t.send({ method: 'notifications/cancelled', params: { requestId: 2, reason: 'x' } }, t.sid)
    assert.deepEqual(await p, { r: { how: 'gone' }, end: false })
    assert.equal((await d.next())!.method, 'notifications/cancelled', '取消以后窗口要收掉')
  } finally {
    t.close()
  }
})

test('别人的会话号当没有；不带凭据的 DELETE 结束不了会话；带 Origin 的一律拒绝', async () => {
  const t = await setup(async () => 'ok')
  try {
    const list = { id: 3, method: 'tools/list' }
    assert.equal((await t.send(list, { ...t.sid, 'x-key': 'k2' })).status, 404)
    assert.equal((await t.send(undefined, { ...t.sid, 'x-key': '' }, 'DELETE')).status, 401)
    assert.equal((await t.send(undefined, { ...t.sid, 'x-key': 'k2' }, 'DELETE')).status, 404)
    assert.equal((await t.send(list, t.sid)).status, 200, '上面几次都没有动到这个会话')
    assert.equal((await t.send(list, { ...t.sid, origin: 'http://127.0.0.1:1' })).status, 403)
    assert.equal((await t.send(undefined, t.sid, 'DELETE')).status, 200)
    assert.equal((await t.send(list, t.sid)).status, 404)
  } finally {
    t.close()
  }
})
