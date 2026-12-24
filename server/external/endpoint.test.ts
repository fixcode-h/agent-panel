/**
 * 对外入口的大门（ADR 0114）：起真的 HTTP，核对网页和外网来的进不来、没凭据的什么都看不到、
 * 先认面板再给凭据、卸下后马上失效并停掉它在跑的作业。运行：npm run test:unit
 */
import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { after, test } from 'node:test'
import { serve } from '@hono/node-server'
import { Hono } from 'hono'

const data = mkdtempSync(path.join(tmpdir(), 'ap-external-'))
process.on('exit', () => rmSync(data, { recursive: true, force: true }))
process.env.AGENT_PANEL_DATA = data
const { getCli } = await import('../../shared/clis.ts')
const { parseEntry, parseKey } = await import('../../shared/external/files.ts')
const { bearerOf, EXTERNAL_PATHS, SESSION_HEADER } = await import('../../shared/external/protocol.ts')
const { addSource } = await import('./catalog.ts')
const { externalListening, installExternalEntry, stopExternal } = await import('./index.ts')
const { jobBox } = await import('./jobs.ts')
const { dropKey, ensureKey } = await import('./keys.ts')

const mount = path.join(data, 'mount')
const root = new Hono()
installExternalEntry(root, { projects: async () => [], agents: async () => [], version: '9.9.9' })
const server = serve({ fetch: root.fetch, port: 0, hostname: '127.0.0.1' })
await new Promise((r) => server.once('listening', r))
const port = (server.address() as AddressInfo).port
const url = (p: string) => `http://127.0.0.1:${port}${p}`
after(() => server.close())

let ran = 0
let stopped = false
addSource({
  id: 'test',
  tools: async () => ({
    tools: [
      {
        name: 'slow_build',
        perms: () => ['panel.read'],
        needsProject: false,
        what: () => '编译',
        pluginId: 'panel',
        tool: {
          name: 'slow_build',
          description: '',
          inputSchema: { type: 'object' },
          call: (_a, ctx) => {
            ran++
            return new Promise((_, reject) =>
              ctx.signal!.addEventListener('abort', () => {
                stopped = true
                reject(ctx.signal!.reason)
              }),
            )
          },
        },
      },
    ],
  }),
})

const post = (p: string, body: unknown, headers: Record<string, string> = {}) =>
  fetch(url(p), {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...headers },
    body: JSON.stringify(body),
  })
const rpc = (method: string, params: object = {}, id = 1) => ({ jsonrpc: '2.0', id, method, params })

test('对外入口：先认面板再给凭据，网页、外网、没凭据的进不来，卸下后马上失效', async () => {
  const cli = getCli('codex')!
  await ensureKey(cli, [])
  const key = parseKey(readFileSync(path.join(mount, 'keys', 'codex.json'), 'utf8'))
  assert.ok(key && key !== 'newer')
  const auth = { authorization: bearerOf(key) }
  await externalListening(port)
  const entry = parseEntry(readFileSync(path.join(mount, 'entry.json'), 'utf8'))
  assert.ok(entry && entry !== 'newer' && entry.port === port && entry.pid === process.pid)

  const nonce = 'n'.repeat(22)
  const hello = await post(EXTERNAL_PATHS.hello, { id: key.id, nonce })
  assert.deepEqual(await hello.json(), {
    proof: createHmac('sha256', key.key).update(nonce).digest('base64url'),
    version: '9.9.9',
  })
  assert.equal((await post(EXTERNAL_PATHS.hello, { id: 'other', nonce })).status, 401)

  const init = rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {} })
  const status = async (h: Record<string, string>) => (await post(EXTERNAL_PATHS.mcp, init, h)).status
  assert.equal(await status({}), 401)
  assert.equal(await status({ authorization: bearerOf({ id: key.id, key: 'x'.repeat(43) }) }), 401)
  assert.equal(await status({ ...auth, origin: `http://127.0.0.1:${port}` }), 403, '面板自己的网页也不行')
  assert.equal(await status({ ...auth, 'x-forwarded-for': '1.2.3.4' }), 403, '反向代理转进来的')

  const opened = await post(EXTERNAL_PATHS.mcp, init, auth)
  assert.equal(opened.status, 200)
  const session = { ...auth, 'mcp-session-id': opened.headers.get('mcp-session-id')!, [SESSION_HEADER]: 's1' }
  const list = (await (await post(EXTERNAL_PATHS.mcp, rpc('tools/list'), session)).json()) as any
  assert.deepEqual(
    list.result.tools.map((x: { name: string }) => x.name),
    ['slow_build', 'panel_job'],
  )
  assert.deepEqual(list.result._meta, { 'agent-panel/root': '' })

  const going = post(EXTERNAL_PATHS.mcp, rpc('tools/call', { name: 'slow_build', arguments: {} }, 2), session)
  while (!ran) await new Promise((r) => setTimeout(r, 5))
  await dropKey('codex')
  await (await going).text()
  await new Promise((r) => setTimeout(r, 5))
  assert.equal(stopped, true)
  assert.equal(jobBox.busy(), 0)
  assert.equal((await post(EXTERNAL_PATHS.mcp, rpc('tools/list'), session)).status, 404, '会话已经断开')
  assert.equal(await status(auth), 401, '重新握手也不认了')
})

test('重启前写上「正在重启」，之后进程正常退出也不把它删掉', async () => {
  const file = path.join(mount, 'entry.json')
  await stopExternal({ restarting: true })
  await stopExternal()
  assert.ok(existsSync(file))
  const now = parseEntry(readFileSync(file, 'utf8'))
  assert.ok(now && now !== 'newer' && now.restarting)
})
