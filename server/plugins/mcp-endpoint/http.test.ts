import assert from 'node:assert/strict'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import test from 'node:test'
import type { McpTool } from '../sdk.ts'
import { createMcpHttpEndpoint, localRequestProblem } from './http.ts'
import { mcpText } from './rpc.ts'

const keys = new Set(['k1'])

function setup(busy?: () => string | undefined) {
  const tool: McpTool = {
    name: 'echo',
    description: '回显',
    inputSchema: { type: 'object', properties: {} },
    call: async () => mcpText('unused'),
  }
  const calls: string[] = []
  const ep = createMcpHttpEndpoint({
    serverInfo: { name: 't', version: '1' },
    identify: (h) => {
      const k = String(h['x-key'] ?? '')
      return keys.has(k) ? { client: { id: k, name: '客户端 ' + k } } : { error: '没有接入凭据' }
    },
    instructions: (c) => `你是 ${c.name}`,
    tools: () => [tool],
    busy,
    call: async (_t, args, ctx) => {
      calls.push(ctx.client.id)
      ctx.progress('一半', 50)
      return mcpText(`hi ${ctx.client.id} ${JSON.stringify(args)}`)
    },
  })
  const srv = http.createServer((req, res) => void ep.handle(req, res))
  return new Promise<{ url: string; close: () => void; calls: string[]; ep: typeof ep }>((resolve) =>
    srv.listen(0, '127.0.0.1', () => {
      const port = (srv.address() as AddressInfo).port
      resolve({
        url: `http://127.0.0.1:${port}/mcp`,
        calls,
        ep,
        close: () => (ep.close(), srv.close()),
      })
    }),
  )
}

const post = (url: string, body: unknown, headers: Record<string, string> = {}) =>
  fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  })

test('没带凭据的握手被拒；带了的拿到会话号，之后的请求按会话号认人', async () => {
  const t = await setup()
  try {
    const no = await post(t.url, { jsonrpc: '2.0', id: 1, method: 'initialize', params: {} })
    assert.equal(no.status, 401)
    const ok = await post(t.url, { jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }, { 'x-key': 'k1' })
    assert.equal(ok.status, 200)
    const sid = ok.headers.get('mcp-session-id')!
    assert.ok(sid)
    assert.equal(((await ok.json()) as any).result.instructions, '你是 客户端 k1')
    const r = await post(
      t.url,
      { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'echo', arguments: { a: 1 } } },
      { 'x-key': 'k1', 'mcp-session-id': sid },
    )
    assert.equal(((await r.json()) as any).result.content[0].text, 'hi k1 {"a":1}')
    // 不认识的会话号：404，客户端重新握手
    const gone = await post(
      t.url,
      { jsonrpc: '2.0', id: 3, method: 'tools/list' },
      { 'x-key': 'k1', 'mcp-session-id': 'x' },
    )
    assert.equal(gone.status, 404)
    // 凭据撤销后，已有会话也不放行
    keys.delete('k1')
    const revoked = await post(
      t.url,
      { jsonrpc: '2.0', id: 4, method: 'tools/list' },
      { 'x-key': 'k1', 'mcp-session-id': sid },
    )
    assert.equal(revoked.status, 401)
    assert.equal(t.ep.sessions().length, 0)
  } finally {
    keys.add('k1')
    t.close()
  }
})

test('带 progressToken 且接受事件流：先推进度，最后一条是结果', async () => {
  const t = await setup()
  try {
    const init = await post(t.url, { jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }, { 'x-key': 'k1' })
    const sid = init.headers.get('mcp-session-id')!
    const r = await post(
      t.url,
      {
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: { name: 'echo', arguments: {}, _meta: { progressToken: 7 } },
      },
      { 'x-key': 'k1', 'mcp-session-id': sid, accept: 'application/json, text/event-stream' },
    )
    assert.match(r.headers.get('content-type') ?? '', /text\/event-stream/)
    const events = (await r.text())
      .split('\n')
      .filter((l) => l.startsWith('data: '))
      .map((l) => JSON.parse(l.slice(6)))
    assert.equal(events[0].method, 'notifications/progress')
    assert.equal(events[0].params.progressToken, 7)
    assert.equal(events[0].params.message, '一半')
    assert.equal(events.at(-1).id, 2)
  } finally {
    t.close()
  }
})

test('正在交接时新调用回 503，握手和列工具照常', async () => {
  const t = await setup(() => '主机正在交接，稍后重试')
  try {
    const init = await post(t.url, { jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }, { 'x-key': 'k1' })
    const sid = init.headers.get('mcp-session-id')!
    const list = await post(
      t.url,
      { jsonrpc: '2.0', id: 2, method: 'tools/list' },
      { 'x-key': 'k1', 'mcp-session-id': sid },
    )
    assert.equal(((await list.json()) as any).result.tools[0].name, 'echo')
    const r = await post(
      t.url,
      { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'echo' } },
      { 'x-key': 'k1', 'mcp-session-id': sid },
    )
    assert.equal(r.status, 503)
    assert.deepEqual(t.calls, [])
  } finally {
    t.close()
  }
})

test('只认本机 Host，网页来源拒绝，浏览器扩展放行', () => {
  assert.equal(localRequestProblem({ host: '127.0.0.1:17871' }), '')
  assert.ok(localRequestProblem({ host: 'evil.example:17871' }))
  assert.ok(localRequestProblem({ host: 'localhost:1', origin: 'https://evil.example' }))
  assert.equal(localRequestProblem({ host: 'localhost:1', origin: 'chrome-extension://abc' }), '')
})
