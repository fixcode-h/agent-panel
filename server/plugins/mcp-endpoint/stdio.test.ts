/**
 * 转接程序：调用送到以后对面断了，会改东西的不许再发第二遍，只是查、只是等结果的重新握手接着问。
 * 面板那条 mount/bridge.mjs 的整条路在 server/external/bridge/main.test.ts
 */
import assert from 'node:assert/strict'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { createInterface } from 'node:readline'
import { PassThrough } from 'node:stream'
import { after, test } from 'node:test'
import { mcpText } from './rpc.ts'
import { runStdioBridge } from './stdio.ts'

/** 每个工具头一次都是收到就断线（对面进程没了），第二次才答 */
const seen: string[] = []
const server = http.createServer(async (req, res) => {
  let body = ''
  for await (const c of req) body += c
  const m = JSON.parse(body || '{}')
  if (m.method === 'tools/call') {
    const name = m.params.name
    seen.push(name)
    if (seen.filter((x) => x === name).length === 1) return void req.socket.destroy()
  }
  res.writeHead(200, { 'content-type': 'application/json', 'mcp-session-id': 's' })
  res.end(JSON.stringify({ jsonrpc: '2.0', id: m.id, result: mcpText('好了') }))
})
await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
after(() => server.close())

test('断在半路：只有做两遍也一样的才重发', async () => {
  const io = { in: new PassThrough(), out: new PassThrough() }
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`
  const bridge = runStdioBridge(
    {
      target: async () => ({ url, headers: {} }),
      harmless: (m) => m.params?.name === 'look',
      whenDown: (_m, why) => ({ result: mcpText(why, true) }),
      whenLost: () => ({ result: mcpText('不确定', true) }),
    },
    io,
  )
  const lines = createInterface({ input: io.out })[Symbol.asyncIterator]()
  const call = async (id: number, name: string) => {
    io.in.write(`${JSON.stringify({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: {} } })}\n`)
    return JSON.parse((await lines.next()).value as string).result.content[0].text
  }
  assert.equal(await call(1, 'draw'), '不确定')
  assert.equal(await call(2, 'look'), '好了')
  assert.deepEqual(seen, ['draw', 'look', 'look'])
  io.in.end()
  await bridge.done
})
