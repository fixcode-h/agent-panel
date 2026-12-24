import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { createHmac, randomBytes } from 'node:crypto'
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { createInterface } from 'node:readline'
import test, { type TestContext } from 'node:test'
import type { EntryFile } from '../../../shared/external/files.ts'
import { bearerOf, EXTERNAL_PATHS, ROOT_META, SESSION_HEADER, SPENT_HEADER } from '../../../shared/external/protocol.ts'
import { createMcpHttpEndpoint, type EndpointCallCtx } from '../../plugins/mcp-endpoint/http.ts'
import { mcpText, type RpcMessage } from '../../plugins/mcp-endpoint/rpc.ts'
import { bridgeScript } from './source.ts'

const KEY = { id: 'k1', key: randomBytes(32).toString('base64url') }
/** 已经退出的进程号：面板崩掉以后 entry.json 里留着的就是这种 */
const DEAD_PID = spawnSync(process.execPath, ['-e', '']).pid

const put = (file: string, x: unknown) => {
  mkdirSync(path.dirname(file), { recursive: true })
  writeFileSync(`${file}.tmp`, JSON.stringify({ v: 1, ...(x as object) }))
  renameSync(`${file}.tmp`, file)
}

/** 临时的挂载目录，放好真的 bridge.mjs 和一份凭据 */
async function mountDir(t: TestContext) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'mount-bridge-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  writeFileSync(path.join(dir, 'bridge.mjs'), await bridgeScript())
  put(path.join(dir, 'keys/t.json'), { ...KEY, cli: 't', outside: { sessionMeta: ['turn', 'sid'] } })
  const entry = (x: Partial<EntryFile>) =>
    put(path.join(dir, 'entry.json'), { pid: process.pid, version: '1', startedAt: String(Date.now()), rev: 1, ...x })
  return { dir, entry }
}

/** 假面板：真的 MCP 入口加上 hello，工具做什么由用例给 */
async function fakePanel(
  t: TestContext,
  call: (ctx: EndpointCallCtx) => Promise<string>,
  tools: () => string[] = () => ['work'],
) {
  const seen: { auth: string[]; calls: number } = { auth: [], calls: 0 }
  const ep = createMcpHttpEndpoint({
    serverInfo: { name: 'p', version: '1' },
    identify: (h) => {
      seen.auth.push(String(h.authorization))
      return h.authorization === bearerOf(KEY) ? { client: { id: 't', name: '' } } : { error: '不认识' }
    },
    instructions: () => '面板的说明',
    tools: () =>
      tools().map((name) => ({
        name,
        description: '',
        inputSchema: { type: 'object', properties: {} },
        call: async () => mcpText(''),
      })),
    listMeta: () => ({ [ROOT_META]: '' }),
    stream: 'always',
    origin: 'none',
    call: async (_t, _a, ctx) => (seen.calls++, mcpText(await call(ctx))),
  })
  const srv = http.createServer(async (req, res) => {
    if (req.url !== EXTERNAL_PATHS.hello) return void ep.handle(req, res)
    let body = ''
    for await (const c of req) body += c
    const proof = createHmac('sha256', KEY.key).update(JSON.parse(body).nonce).digest('base64url')
    res.end(JSON.stringify({ proof, version: '1' }))
  })
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r))
  const kill = () => (ep.close(), srv.closeAllConnections(), srv.close())
  t.after(kill)
  return { seen, kill, expire: () => ep.drop('t'), port: (srv.address() as AddressInfo).port }
}

/** 把 bridge.mjs 当 CLI 那样拉起来 */
function cli(t: TestContext, dir: string, env: Record<string, string> = {}) {
  const { AGENT_PANEL_RUN: _, ...clean } = process.env
  const p = spawn(process.execPath, [path.join(dir, 'bridge.mjs'), '--agent', 't'], {
    cwd: dir,
    env: { ...clean, ...env },
    stdio: ['pipe', 'pipe', 'ignore'],
  })
  t.after(() => p.kill('SIGKILL'))
  const got: RpcMessage[] = []
  const waits = new Set<() => void>()
  createInterface({ input: p.stdout }).on('line', (l) => {
    got.push(JSON.parse(l))
    for (const w of waits) w()
  })
  const send = (m: object) => void p.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...m })}\n`)
  const until = (want: (m: RpcMessage) => boolean, ms = 8000) =>
    new Promise<RpcMessage>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`没等到，收到的是 ${JSON.stringify(got)}`)), ms)
      const look = () => {
        const m = got.find(want)
        if (!m) return
        clearTimeout(timer)
        waits.delete(look)
        resolve(m)
      }
      waits.add(look)
      look()
    })
  let n = 0
  const ask = (method: string, params: object = {}) => {
    const id = `c${++n}`
    send({ id, method, params })
    return { id, reply: until((m) => m.id === id && !m.method) }
  }
  const call = (params: object = {}) => ask('tools/call', { name: 'work', arguments: {}, ...params })
  const textOf = async (r: { reply: Promise<RpcMessage> }) => (await r.reply).result.content[0].text as string
  const listed = async () => (await ask('tools/list').reply).result.tools.map((x: { name: string }) => x.name)
  return { p, got, send, until, ask, call, textOf, listed }
}

const HELLO = { protocolVersion: '2025-06-18', capabilities: { elicitation: {} } }

test('面板没开也能起来，列上次的清单；打开、重启以后同一个会话接着用', { timeout: 30_000 }, async (t) => {
  const { dir, entry } = await mountDir(t)
  put(path.join(dir, 'tools/t/base.json'), { root: '', instructions: '上次的说明', tools: [{ name: 'old' }] })
  const c = cli(t, dir)
  // 两家启动时先问这个，回得慢就起不来
  assert.equal((await c.ask('server/discover').reply).error?.code, -32601)
  const init = (await c.ask('initialize', HELLO).reply).result
  assert.deepEqual([init.protocolVersion, init.instructions], ['2025-06-18', '上次的说明'])
  assert.deepEqual(await c.listed(), ['old'])
  assert.match(await c.textOf(c.call()), /面板没开/)

  const headers: (string | undefined)[][] = []
  const work = async (ctx: EndpointCallCtx) => {
    headers.push([ctx.headers[SESSION_HEADER], ctx.headers[SPENT_HEADER]].map(String))
    return 'done'
  }
  const one = await fakePanel(t, work)
  entry({ port: one.port })
  await c.until((m) => m.method === 'notifications/tools/list_changed')
  assert.deepEqual(await c.listed(), ['work'])
  one.expire() // 会话放久了被面板清掉：重新握手再发，CLI 感觉不到
  assert.equal(await c.textOf(c.call({ _meta: { turn: { sid: 's1' } } })), 'done')

  // 更新面板：先写 restarting 再退，新的那个换了端口。用户在这中间调的要等到它回来，等了多久要报上去
  entry({ port: one.port, restarting: new Date().toISOString() })
  const waiting = c.call({ _meta: { turn: { sid: 's2' } } })
  const dropped = c.call()
  one.kill()
  await new Promise((r) => setTimeout(r, 300))
  // 等着的时候用户按了 Esc：面板回来以后不能再去执行
  c.send({ method: 'notifications/cancelled', params: { requestId: dropped.id } })
  dropped.reply.catch(() => {})
  const two = await fakePanel(t, work)
  entry({ port: two.port })
  assert.equal(await c.textOf(waiting), 'done')
  assert.equal(await c.textOf(c.call({ _meta: { turn: { sid: 's3' } } })), 'done')
  assert.deepEqual([one.seen.calls, two.seen.calls], [1, 2])
  assert.deepEqual(
    headers.map((h) => h[0]),
    ['s1', 's2', 's3'],
  )
  assert.ok(Number(headers[1]![1]) >= 300)
})

test(
  '工具跑到一半面板没了：马上回「不确定」，只执行过一次，窗口收掉，迟到的答案不给新的面板',
  { timeout: 30_000 },
  async (t) => {
    const { dir, entry } = await mountDir(t)
    const answers: unknown[] = []
    const work = async (ctx: EndpointCallCtx) => {
      answers.push(await ctx.elicit!('可以吗', { timeoutMs: 20_000 }))
      return 'done'
    }
    const one = await fakePanel(t, work)
    entry({ port: one.port, pid: DEAD_PID })
    const c = cli(t, dir)
    await c.ask('initialize', HELLO).reply
    const doing = c.call()
    const window = await c.until((m) => m.method === 'elicitation/create')
    const from = Date.now()
    one.kill()
    assert.match(await c.textOf(doing), /不确定/)
    assert.ok(Date.now() - from < 2000)
    assert.equal((await c.until((m) => m.method === 'notifications/cancelled')).params.requestId, window.id)
    assert.match(await c.textOf(c.call()), /面板没开/)

    const two = await fakePanel(t, work)
    entry({ port: two.port })
    c.send({ id: window.id, result: { action: 'accept' } })
    const again = c.call()
    const second = await c.until((m) => m.method === 'elicitation/create' && m.id !== window.id)
    c.send({ id: second.id, result: { action: 'decline' } })
    assert.equal(await c.textOf(again), 'done')
    assert.deepEqual([one.seen.calls, two.seen.calls], [1, 1])
    assert.equal((answers.at(-1) as { how: string }).how, 'decline')
  },
)

test('端口被别的程序占了：不把凭据发给它，当面板没开', async (t) => {
  const { dir, entry } = await mountDir(t)
  const heard: string[] = []
  const other = http.createServer((req, res) => {
    heard.push(JSON.stringify(req.headers))
    req.on('data', (d) => heard.push(String(d)))
    res.end('{"proof":"","ok":true}')
  })
  await new Promise<void>((r) => other.listen(0, '127.0.0.1', r))
  t.after(() => other.close())
  entry({ port: (other.address() as AddressInfo).port })
  const c = cli(t, dir)
  await c.ask('initialize', HELLO).reply
  assert.match(await c.textOf(c.call()), /面板没开/)
  assert.ok(heard.length > 0)
  assert.doesNotMatch(heard.join('\n'), new RegExp(KEY.key))
})

test('面板自己起的 CLI：一个工具都不给，也不去连面板', async (t) => {
  const { dir, entry } = await mountDir(t)
  const one = await fakePanel(t, async () => 'done')
  entry({ port: one.port })
  const c = cli(t, dir, { AGENT_PANEL_RUN: '1' })
  await c.ask('initialize', HELLO).reply
  assert.deepEqual(await c.listed(), [])
  assert.equal((await c.call().reply).result.isError, true)
  assert.deepEqual(one.seen.auth, [])
})
