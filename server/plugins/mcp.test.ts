import assert from 'node:assert/strict'
import path from 'node:path'
import test from 'node:test'
import { openPluginMcp, pluginMcpApi, type McpTool } from './mcp.ts'
import { clearPluginEffects, pluginExtra } from './effects.ts'

const cwd = path.resolve('/proj')

/** 工具调用按事件流回：取出全部消息（进度通知和最后的结果） */
async function callRaw(url: string, name: string, args: Record<string, unknown> = {}, meta?: object) {
  const token = url.split('/').pop()!
  const res = await pluginMcpApi(40).request(`/${token}`, {
    method: 'POST',
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name, arguments: args, ...(meta && { _meta: meta }) },
    }),
  })
  assert.match(res.headers.get('content-type') ?? '', /text\/event-stream/)
  return (await res.text())
    .split('\n')
    .filter((l) => l.startsWith('data:'))
    .map((l) => JSON.parse(l.slice(5)) as { method?: string; params?: any; result?: Record<string, unknown> })
}

async function call(url: string, name: string, args: Record<string, unknown> = {}) {
  return (await callRaw(url, name, args)).find((x) => x.result)!.result!
}

test('插件工具声明改文件：执行前过守卫，成功后改动记下来、不交给 Agent', async () => {
  clearPluginEffects()
  let ran = 0
  const changed: string[][] = []
  const write: McpTool = {
    name: 'write_asset',
    description: '',
    inputSchema: {},
    effect: 'edit',
    targets: (a) => [String(a.path)],
    call: async () => {
      ran++
      return { content: [{ type: 'text', text: '写好了' }], changed: ['Content/A.uasset'] }
    },
  }
  const seen: string[][] = []
  const m = openPluginMcp('ue', 'ue', 'task1', () => [write], undefined, {
    cwd,
    guardEdit: async (_tool, paths) => {
      seen.push(paths)
      return paths[0] === 'Content/Locked.uasset' ? '【面板】只读' : ''
    },
    changed: (f) => changed.push(f),
  })
  const denied = await call(m.url, 'write_asset', { path: 'Content/Locked.uasset' })
  assert.equal(denied.isError, true)
  assert.equal(ran, 0, '守卫拒绝时不执行')
  const ok = await call(m.url, 'write_asset', { path: 'Content/A.uasset' })
  assert.equal(ok.isError, undefined)
  assert.equal(ok.changed, undefined, 'changed 不交给 Agent')
  assert.deepEqual(changed, [[path.join(cwd, 'Content/A.uasset')]])
  assert.deepEqual(seen, [['Content/Locked.uasset'], ['Content/A.uasset']])
  assert.deepEqual(pluginExtra('task1', '').files, ['Content/A.uasset'])
  m.close()
})

/** 一个一直不返回、记下有没有收到取消的工具 */
function hanging(timeoutSec?: number) {
  const seen = { aborted: false }
  const tool: McpTool = {
    name: 'compile',
    description: '',
    inputSchema: {},
    ...(timeoutSec && { timeoutSec }),
    call: (_a, ctx) =>
      new Promise(() => {
        ctx.signal?.addEventListener('abort', () => (seen.aborted = true))
      }),
  }
  return { tool, seen }
}

test('插件工具跑到一半这一轮结束：调用被取消，插件收到 signal，Agent 那边按出错返回', async () => {
  const { tool, seen } = hanging()
  const m = openPluginMcp('ue', 'ue', 'task2', () => [tool])
  const pending = call(m.url, 'compile')
  await new Promise((r) => setTimeout(r, 20))
  m.close()
  const r = await pending
  assert.equal(r.isError, true)
  assert.equal(seen.aborted, true)
})

test('插件工具声明了 timeoutSec：到时间按出错返回并取消', async () => {
  const { tool, seen } = hanging(0.05)
  const m = openPluginMcp('ue', 'ue', 'task3', () => [tool])
  const r = await call(m.url, 'compile')
  assert.equal(r.isError, true)
  assert.match(JSON.stringify(r.content), /超过 0\.05 秒/)
  assert.equal(seen.aborted, true)
  m.close()
})

test('CLI 发 notifications/cancelled：对应的那次调用被取消', async () => {
  const { tool, seen } = hanging()
  const m = openPluginMcp('ue', 'ue', 'task4', () => [tool])
  const token = m.url.split('/').pop()!
  const pending = call(m.url, 'compile')
  await new Promise((r) => setTimeout(r, 20))
  await pluginMcpApi().request(`/${token}`, {
    method: 'POST',
    body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 1 } }),
  })
  assert.equal((await pending).isError, true)
  assert.equal(seen.aborted, true)
  m.close()
})

test('插件工具报进度：交给这一轮的 progress，带服务名和工具名', async () => {
  const seen: string[] = []
  const tool: McpTool = {
    name: 'compile',
    description: '',
    inputSchema: {},
    call: async (_a, ctx) => {
      ctx.progress?.('编译 1/2')
      ctx.progress?.('编译 2/2')
      return { content: [{ type: 'text', text: '好了' }] }
    },
  }
  const m = openPluginMcp('ue', 'ue', 'task5', () => [tool], undefined, {
    cwd,
    progress: (server, name, text) => seen.push(`${server}/${name}/${text}`),
  })
  await call(m.url, 'compile')
  assert.deepEqual(seen, ['ue/compile/编译 1/2', 'ue/compile/编译 2/2'])
  m.close()
})

test('插件的长任务交给面板的后台命令（G1）：ctx.background 交到这一轮的后台命令，info 原样回给插件', async () => {
  const jobs: unknown[] = []
  const tool: McpTool = {
    name: 'export_tables',
    description: '',
    inputSchema: {},
    call: async (_a, ctx) => {
      const r = await ctx.background!({ name: '导表', command: 'node export.mjs', exclusive: true })
      return { content: [{ type: 'text', text: r.info }] }
    },
  }
  const m = openPluginMcp('tables', 'tables', 'task6', () => [tool], undefined, {
    cwd,
    background: async (job) => {
      jobs.push(job)
      return { ok: true, info: '已放到后台（编号 0a1b2c3d）。' }
    },
  })
  const r = (await call(m.url, 'export_tables')) as { content: { text: string }[] }
  assert.deepEqual(jobs, [{ name: '导表', command: 'node export.mjs', exclusive: true }])
  assert.match(r.content[0].text, /已放到后台（编号 0a1b2c3d）/)
  // 没有后台命令的场合（工作流节点）不给这个函数，插件照旧自己跑
  const none: McpTool = {
    ...tool,
    name: 'probe',
    call: async (_a, ctx) => ({ content: [{ type: 'text', text: String(!!ctx.background) }] }),
  }
  const m2 = openPluginMcp('tables', 'tables', 'task7', () => [none], undefined, { cwd })
  assert.equal(((await call(m2.url, 'probe')) as { content: { text: string }[] }).content[0].text, 'false')
  m.close()
  m2.close()
})

test('旧插件还在请父对话代跑（ctx.askParent，已去掉）：回一句先升级插件，不是报「不是函数」', async () => {
  const tool: McpTool = {
    name: 'old',
    description: '',
    inputSchema: {},
    call: async (_a, ctx) => {
      const r = await ctx.askParent!({ text: '请在主对话跑', scenario: 'a.json' })
      return { content: [{ type: 'text', text: r.info }], isError: !r.ok }
    },
  }
  const m = openPluginMcp('ue', 'ue', 'task-old', () => [tool], undefined, { cwd })
  const r = (await call(m.url, 'old')) as { content: { text: string }[]; isError?: boolean }
  assert.equal(r.isError, true)
  assert.match(r.content[0].text, /插件「ue」的版本太旧.*先升级插件（设置 → 插件）/)
  m.close()
})

test('插件工具等用户点授权卡：等待期间发进度通知（Claude Code 300 秒没进度就掐断），点了再回结果', async () => {
  let answer: (r: { allow: boolean; message: string }) => void = () => {}
  const tool: McpTool = {
    name: 'run_test',
    description: '',
    inputSchema: {},
    call: async (_a, ctx) => {
      const r = await ctx.confirm!({ title: '要跑测试吗？' })
      return { content: [{ type: 'text', text: r.allow ? '跑了' : '没跑' }] }
    },
  }
  const m = openPluginMcp(
    'ue',
    'ue',
    'task-keep',
    () => [tool],
    (_req) => new Promise((r) => (answer = r)),
  )
  const pending = callRaw(m.url, 'run_test', {}, { progressToken: 'p1' })
  await new Promise((r) => setTimeout(r, 120))
  answer({ allow: true, message: '' })
  const out = await pending
  const progress = out.filter((x) => x.method === 'notifications/progress')
  assert.ok(progress.length >= 1, '等卡片时发了进度')
  assert.equal(progress[0].params.progressToken, 'p1')
  assert.deepEqual(out.at(-1)?.result?.content, [{ type: 'text', text: '跑了' }])
  m.close()
})

test('CLI 断开这次调用：授权卡收到取消信号、跟着作废', async () => {
  let cardSignal: AbortSignal | undefined
  const tool: McpTool = {
    name: 'run_test',
    description: '',
    inputSchema: {},
    call: async (_a, ctx) => {
      await ctx.confirm!({ title: '要跑测试吗？' })
      return { content: [{ type: 'text', text: '' }] }
    },
  }
  const m = openPluginMcp(
    'ue',
    'ue',
    'task-cut',
    () => [tool],
    (_req, signal) => {
      cardSignal = signal
      return new Promise(() => {})
    },
  )
  const token = m.url.split('/').pop()!
  const ac = new AbortController()
  const res = await pluginMcpApi().request(`/${token}`, {
    method: 'POST',
    signal: ac.signal,
    body: JSON.stringify({ jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'run_test', arguments: {} } }),
  })
  const reader = res.body!.getReader()
  await new Promise((r) => setTimeout(r, 30))
  assert.equal(cardSignal?.aborted, false)
  await reader.cancel()
  await new Promise((r) => setTimeout(r, 30))
  assert.equal(cardSignal?.aborted, true, '卡片的信号跟着取消')
  m.close()
})

test('插件工具的代码自己出错：带「插件出错」开头，和插件写明原因抛的 Error 分得开', async () => {
  const m = openPluginMcp('demo', 'demo', 'task-broken', () => [
    {
      name: 'why',
      description: '',
      inputSchema: {},
      call: async () => Promise.reject(new Error('编辑器没开：先打开它')),
    },
    {
      name: 'bug',
      description: '',
      inputSchema: {},
      call: async (a) => ({ content: [{ type: 'text', text: (a.missing as { x: string }).x }] }),
    },
  ])
  const text = async (name: string) => {
    const r = await call(m.url, name)
    assert.equal(r.isError, true)
    return (r.content as { text: string }[])[0].text
  }
  assert.equal(await text('why'), '编辑器没开：先打开它')
  assert.match(await text('bug'), /^插件出错，这一步没有做成：.*undefined/)
  m.close()
})
