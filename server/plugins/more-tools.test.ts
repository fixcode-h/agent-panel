/**
 * 协调器收起插件工具（工具上的 deferFor）：插件自己的清单里不列、面板的 more_tools 里看得到名字和作用，经它能查用法、能真的执行，
 * 守卫、取消、心跳都和直接调一样；全能对话、子对话（没有父对话模式）一个不少。运行：npx tsx --test server/plugins/more-tools.test.ts
 */
import assert from 'node:assert/strict'
import path from 'node:path'
import test from 'node:test'
import { askMcpApi, openAskBridge } from '../ask-mcp.ts'
import { PLUGIN_LIMITS } from './limit.ts'
import { openPluginMcp, pluginMcpApi, type McpTool } from './mcp.ts'
import type { ProxySession } from '../mcp-proxy/session.ts'

type Entry = { name: string; description: string; inputSchema: unknown }

const tool = (name: string, more: Partial<McpTool> = {}): McpTool => ({
  name,
  description: `${name} 的完整说明。第二句。`,
  inputSchema: { type: 'object', properties: { target: { type: 'string' } } },
  guide: { title: `${name} 显示名`, summary: `${name} 的作用`, useWhen: `要 ${name} 时` },
  call: async (args) => ({ content: [{ type: 'text', text: `${name} 收到 ${JSON.stringify(args)}` }] }),
  ...more,
})
const hidden = (name: string, more: Partial<McpTool> = {}) => tool(name, { deferFor: ['coordinate'], ...more })

const post = (api: { request: ReturnType<typeof askMcpApi>['request'] }, at: string, msg: unknown) =>
  api.request(at, { method: 'POST', body: JSON.stringify(msg), headers: { 'content-type': 'application/json' } })
/** 事件流和普通 JSON 都读成最后那条带 result 的消息 */
async function resultOf(res: Response) {
  const body = await res.text()
  const msgs = body.startsWith('data:') || body.startsWith(':') ? body.match(/^data:.*$/gm)! : [`data:${body}`]
  return msgs.map((l) => JSON.parse(l.slice(5))).find((m) => m.result)?.result
}

/** 开一轮：一个插件服务 ue 加面板服务，返回两边的清单和调用 */
function round(mode: string | undefined, tools: McpTool[], hooks?: Parameters<typeof openPluginMcp>[5]) {
  const m = openPluginMcp('ue', 'ue', 't1', () => tools, undefined, hooks, undefined, mode)
  let deferredChars: { name: string; chars: number }[] = []
  const panel = openAskBridge({
    ask: () => {},
    onTools: (_listed, deferred) => (deferredChars = deferred),
    plugins: mode ? [m.more] : [],
  })
  const id = (url: string) => url.split('/').pop()
  const rpc = (method: string, params?: unknown, rpcId: number | string = 1) => ({
    jsonrpc: '2.0',
    id: rpcId,
    method,
    params,
  })
  const plugin = async (msg: unknown) => resultOf(await post(pluginMcpApi(), `/${id(m.url)}`, msg))
  const ask = async (msg: unknown) => resultOf(await post(askMcpApi(), `/ask/${id(panel.url)}`, msg))
  const more = (args: unknown, rpcId?: number) => ask(rpc('tools/call', { name: 'more_tools', arguments: args }, rpcId))
  return {
    close: () => (m.close(), panel.close()),
    session: m,
    panelToken: id(panel.url)!,
    listed: async () => ((await plugin(rpc('tools/list'))).tools as Entry[]).map((x) => x.name),
    panelList: async () => (await ask(rpc('tools/list'))).tools as Entry[],
    direct: (name: string, args: unknown = {}) => plugin(rpc('tools/call', { name, arguments: args })),
    more,
    text: async (args: unknown) => (await more(args)).content[0].text as string,
    deferredChars: () => deferredChars,
  }
}

test('协调器：写了 deferFor 的不直接列出，名字和作用在 more_tools 里；直接按名字调照样执行', async () => {
  const r = round('coordinate', [tool('ue_status'), hidden('ue_set'), hidden('ue_log')])
  assert.deepEqual(await r.listed(), ['ue_status'])
  const entry = (await r.panelList()).find((x) => x.name === 'more_tools')!
  assert.match(entry.description, /ue\/ue_set（ue_set 显示名：ue_set 的作用）、ue\/ue_log/)
  assert.doesNotMatch(entry.description, /ue\/ue_status/, '直接列着的不重复介绍')
  assert.doesNotMatch(entry.description, /完整说明/, '完整说明查用法时才给')
  assert.deepEqual(
    r.deferredChars().map((x) => x.name),
    ['ue/ue_set', 'ue/ue_log'],
    '会话栏的细分里算按需取用',
  )
  // 记住了名字的模型、保活的旧进程会直接调
  assert.match((await r.direct('ue_set', { target: 'A' })).content[0].text, /ue_set 收到 {"target":"A"}/)
  r.close()
})

test('全能对话、子对话（没有模式）和没写 deferFor 的插件：清单一个不少，more_tools 不提', async () => {
  const all = [tool('ue_status'), hidden('ue_set')]
  for (const mode of ['solo', undefined]) {
    const r = round(mode, all)
    assert.deepEqual(await r.listed(), ['ue_status', 'ue_set'], String(mode))
    assert.ok(!(await r.panelList()).some((x) => x.name === 'more_tools'), String(mode))
    r.close()
  }
  const old = round('coordinate', [tool('ue_status'), tool('ue_set')])
  assert.deepEqual(await old.listed(), ['ue_status', 'ue_set'])
  assert.ok(!(await old.panelList()).some((x) => x.name === 'more_tools'))
  old.close()
})

test('经 more_tools：只写 name 给完整用法，带 arguments 真的执行，三种名字都认', async () => {
  const r = round('coordinate', [tool('ue_status'), hidden('ue_set')])
  const usage = await r.text({ name: 'ue/ue_set' })
  assert.match(usage, /ue_set 的完整说明/)
  assert.match(usage, /什么时候用：要 ue_set 时/)
  assert.match(usage, /"target"/)
  for (const name of ['ue/ue_set', 'ue_set', 'mcp__ue__ue_set'])
    assert.equal(await r.text({ name, arguments: { target: 'B' } }), 'ue_set 收到 {"target":"B"}', name)
  assert.equal(await r.text({ name: 'ue/ue_set', arguments: '{"target":"C"}' }), 'ue_set 收到 {"target":"C"}')
  // 没收起来的从这里调也执行，不为入口不对把人挡回去
  assert.match(await r.text({ name: 'ue/ue_status', arguments: {} }), /ue_status 收到/)
  assert.match(
    await r.text({ name: 'ue/' }),
    /ue 收在 more_tools 里的工具.*\n- ue\/ue_set：ue_set 显示名：ue_set 的作用/,
  )
  r.close()
})

test('写错名字：说清楚有哪些；外部代理也开着时照样先认插件工具', async () => {
  const r = round('coordinate', [hidden('ue_set')])
  const wrong = await r.more({ name: 'ue/ue_nope', arguments: {} })
  assert.equal(wrong.isError, true)
  assert.match(wrong.content[0].text, /ue 没有这个工具：ue_nope。.*\n- ue\/ue_set/)
  const none = await r.more({ name: 'nope', arguments: {} })
  assert.equal(none.isError, true)
  assert.match(none.content[0].text, /没有这个工具：nope。可用的：ue\//)
  // 有外部代理会话：它对不认识的名字会自己报错，插件工具要在它前面认
  const proxy = { plan: { servers: [] }, defs: new Map(), servers: new Map() } as unknown as ProxySession
  const both = openAskBridge({ ask: () => {}, proxy, plugins: [r.session.more] })
  const call = async (name: string) =>
    resultOf(
      await post(askMcpApi(), `/ask/${both.url.split('/').pop()}`, {
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name: 'more_tools', arguments: { name, arguments: {} } },
      }),
    )
  assert.match((await call('ue/ue_set')).content[0].text, /ue_set 收到/)
  assert.match((await call('nope')).content[0].text, /可用的：ue\//, '错误里也列出插件的入口')
  both.close()
  r.close()
})

test('改文件的守卫、改动记录和插件自己报的错都和直接调一样', async () => {
  const cwd = path.resolve('/proj')
  const seen: string[] = []
  const changed: string[][] = []
  const edit = hidden('ue_save', {
    effect: 'edit',
    targets: (a) => [String(a.target)],
    call: async () => ({ content: [{ type: 'text', text: '存好了' }], changed: ['Content/A.uasset'] }),
  })
  const broken = hidden('ue_lua', {
    call: async () => {
      throw new Error('编辑器没开')
    },
  })
  const r = round('coordinate', [edit, broken], {
    cwd,
    guardEdit: async (name, paths) => (seen.push(name), paths[0] === 'locked' ? '【面板】只读' : ''),
    changed: (f) => changed.push(f),
  })
  const denied = await r.more({ name: 'ue/ue_save', arguments: { target: 'locked' } })
  assert.equal(denied.isError, true)
  assert.match(denied.content[0].text, /只读/)
  assert.equal(await r.text({ name: 'ue/ue_save', arguments: { target: 'a' } }), '存好了')
  assert.deepEqual(seen, ['ue · ue_save', 'ue · ue_save'])
  assert.deepEqual(changed, [[path.join(cwd, 'Content/A.uasset')]])
  const err = await r.more({ name: 'ue/ue_lua', arguments: {} })
  assert.equal(err.isError, true)
  assert.match(err.content[0].text, /编辑器没开/)
  r.close()
})

test('CLI 取消经 more_tools 的调用、这一轮结束：插件都收到取消；等待期间走事件流带心跳', async () => {
  let aborted = 0
  const wait = hidden('ue_wait', {
    call: (_a, ctx) => new Promise(() => ctx.signal?.addEventListener('abort', () => aborted++)),
  })
  const r = round('coordinate', [wait])
  const at = `/ask/${r.panelToken}`
  const start = async (id: number) =>
    post(askMcpApi(), at, {
      jsonrpc: '2.0',
      id,
      method: 'tools/call',
      params: { name: 'more_tools', arguments: { name: 'ue/ue_wait', arguments: {} } },
    })
  const first = await start(7)
  assert.match(first.headers.get('content-type') ?? '', /text\/event-stream/, '会等很久的要流式回，免得被 CLI 掐断')
  const running = resultOf(first)
  await new Promise((r) => setTimeout(r, 20))
  await post(askMcpApi(), at, { jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 7 } })
  assert.equal((await running).isError, true)
  assert.equal(aborted, 1)
  const second = start(8).then(resultOf)
  await new Promise((r) => setTimeout(r, 20))
  r.session.close()
  assert.equal((await second).isError, true)
  assert.equal(aborted, 2)
  // 插件关掉以后再调：说清楚原因，不是「没有这个工具」
  const late = await r.more({ name: 'ue/ue_wait', arguments: {} })
  assert.match(late.content[0].text, /已经关掉了/)
  r.close()
})

test('插件取清单出错：面板自己的工具照常，经 more_tools 调时说清是插件的错', async () => {
  const more = {
    server: 'ue',
    tools: async () => {
      throw new Error('连不上')
    },
    call: async () => ({ content: [] }),
    cancel: () => {},
  }
  const s = openAskBridge({ ask: () => {}, plugins: [more] })
  const at = `/ask/${s.url.split('/').pop()}`
  const list = await resultOf(await post(askMcpApi(), at, { jsonrpc: '2.0', id: 1, method: 'tools/list' }))
  assert.deepEqual(
    list.tools.map((x: Entry) => x.name),
    ['ask_user'],
  )
  const params = { name: 'more_tools', arguments: { name: 'ue/ue_set', arguments: {} } }
  const r = await resultOf(await post(askMcpApi(), at, { jsonrpc: '2.0', id: 1, method: 'tools/call', params }))
  assert.match(r.content[0].text, /插件出错：连不上/)
  s.close()
})

test('插件取清单一直不返回：到时间就按出错处理，面板自己的工具清单不跟着卡住', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const m = openPluginMcp('ue', 'ue', 't1', () => new Promise(() => {}), undefined, undefined, undefined, 'coordinate')
  const s = openAskBridge({ ask: () => {}, plugins: [m.more] })
  const at = `/ask/${s.url.split('/').pop()}`
  let names: string[] | undefined
  const list = async () => resultOf(await post(askMcpApi(), at, { jsonrpc: '2.0', id: 1, method: 'tools/list' }))
  void list().then((r) => (names = r.tools.map((x: Entry) => x.name)))
  const settle = async () => {
    for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r))
  }
  await settle()
  t.mock.timers.tick(PLUGIN_LIMITS.tools)
  await settle()
  assert.deepEqual(names, ['ask_user'])
  s.close()
  m.close()
})
