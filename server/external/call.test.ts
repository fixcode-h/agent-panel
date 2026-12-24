/**
 * 面板外的 Agent 调一次工具走的整条路（ADR 0114）：没开放的调不了、没问过的不执行、做得久的回编号再取、
 * 四种「这次调用没了」哪种该停作业。来源、权限表、等多久都换成假的；最后两条走真的来源。运行：npm run test:unit
 */
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { z } from 'zod'
import { setEnabledPlugins, setInstalledPlugins } from '../../shared/plugins/index.ts'
import { PluginManifest } from '../../shared/plugins/types.ts'
import type { PermLevel } from '../../shared/mounts/meta.ts'
import type { Project } from '../../shared/schema.ts'
import type { ElicitResult } from '../plugins/mcp-endpoint/elicit.ts'
import type { McpCallContext, McpResult, McpTool, PluginAction, ServerPlugin } from '../plugins/sdk.ts'
import type { Installed } from '../plugins/store.ts'

const data = mkdtempSync(path.join(tmpdir(), 'ap-outside-call-'))
process.on('exit', () => rmSync(data, { recursive: true, force: true }))
process.env.AGENT_PANEL_DATA = data
const { createOutsideCalls } = await import('./call.ts')
const { newJobBox } = await import('./jobs.ts')
const { SessionEndError } = await import('../plugins/mcp-endpoint/http.ts')
const { SESSION_HEADER, SPENT_HEADER } = await import('../../shared/external/protocol.ts')

const project = { id: 'p1', name: '示例', path: data } as Project
const YES: ElicitResult = { how: 'accept', ms: 3000 }
const NO: ElicitResult = { how: 'decline', ms: 3000 }
const tick = (ms = 5) => new Promise((r) => setTimeout(r, ms))
const text = (r: McpResult) => r.content.map((c) => (c.type === 'text' ? c.text : '')).join('\n')
const idIn = (r: McpResult) => /x_[0-9a-f]+/.exec(text(r))?.[0] ?? ''

interface Fake {
  perm?: string
  readOnly?: boolean
  exclusive?: string
  blocked?: string
  inputSchema?: Record<string, unknown>
  call: (args: Record<string, unknown>, ctx: McpCallContext) => Promise<McpResult>
}

/** 一套假的来源：tools 里的都勾着、都开放；levels 没写的行按先问 */
function setup(tools: Record<string, Fake>, o: { levels?: Record<string, PermLevel>; capMs?: number } = {}) {
  const box = newJobBox()
  const call = createOutsideCalls({
    box,
    capMs: o.capMs ?? 2000,
    projectAt: async () => ({ project }),
    checked: async () => new Set<string>(),
    level: (id) => o.levels?.[id] ?? 'ask',
    label: (id) => `行 ${id}`,
    toolsFor: async ({ only }) => {
      const f = tools[only]
      if (!f) return { tools: [], blocked: {} }
      const tool: McpTool = {
        name: only,
        description: '',
        inputSchema: f.inputSchema ?? { type: 'object' },
        readOnly: f.readOnly,
        call: f.call,
      }
      const x = {
        name: only,
        perms: () => [f.perm ?? 'ue.read'],
        needsProject: true,
        what: () => `用 ${only}`,
        exclusive: f.exclusive,
        tool,
        pluginId: 'ue',
      }
      return { tools: [x], blocked: f.blocked ? { [only]: f.blocked } : {} }
    },
  })
  /** 一次调用。answer 是用户在窗口里点的；不写就是弹不了窗 */
  const go = (
    name: string,
    args: Record<string, unknown> = {},
    x: { answer?: (message: string) => Promise<ElicitResult>; session?: string; spent?: number } = {},
  ) => {
    const ctl = new AbortController()
    const out = call(name, args, {
      client: { id: 'codex', name: 'Codex' },
      callId: '1',
      signal: ctl.signal,
      headers: { [SESSION_HEADER]: x.session ?? 's1', [SPENT_HEADER]: String(x.spent ?? 0) },
      meta: {},
      progress: () => {},
      ...(x.answer && { elicit: x.answer }),
    })
    return { ctl, out }
  }
  return { box, go }
}

const ok = (t: string): McpResult => ({ content: [{ type: 'text', text: t }] })
const levels = { 'ue.read': 'allow', 'ue.edit': 'allow', 'ue.python': 'deny' } as const

/** 一直跑到 release 或被取消的工具 */
function slow() {
  const s = { ran: 0, aborted: false, release: (_t: string) => {} }
  const call: Fake['call'] = (_a, ctx) => {
    s.ran++
    return new Promise((resolve, reject) => {
      s.release = (t) => resolve(ok(t))
      ctx.signal!.addEventListener('abort', () => {
        s.aborted = true
        reject(ctx.signal!.reason)
      })
    })
  }
  return { s, call }
}

test('没开放的、现在用不了的、设成不许的、用户没同意的，一次都不执行', async () => {
  let ran = 0
  const call = async () => (ran++, ok('做了'))
  const { go } = setup(
    {
      ue_blocked: { call, blocked: '这个目录对得上 2 个面板项目' },
      ue_python: { call, perm: 'ue.python' },
      ue_exec: { call, perm: 'ue.exec' },
    },
    { levels },
  )
  const deny = async (name: string, why: RegExp, answer?: () => Promise<ElicitResult>) => {
    const r = await go(name, {}, { answer }).out
    assert.equal(r.isError, true, name)
    assert.match(text(r), why)
  }
  await deny('ue_nothing', /没有对外开放/)
  await deny('knowledge_lookup', /给 Codex 勾上「/)
  await deny('ue_blocked', /2 个面板项目/)
  await deny('ue_python', /「行 ue\.python」在面板里设成了不许/, async () => YES)
  await deny('ue_exec', /弹不出确认窗口/)
  await deny('ue_exec', /用户没有同意/, async () => NO)
  assert.equal(ran, 0)
  assert.equal(text(await go('ue_exec', {}, { answer: async () => YES }).out), '做了')
  assert.equal(ran, 1)
})

test('列了可选值的参数写成别的样子直接退回：权限按字面算成只读，工具里却可能走到别的分支', async () => {
  let ran = 0
  const inputSchema = { type: 'object', properties: { action: { type: 'string', enum: ['list', 'call'] }, fn: {} } }
  const { go } = setup({ ue_call: { call: async () => (ran++, ok('做了')), inputSchema } }, { levels })
  for (const action of [['list'], 'List', { a: 1 }]) {
    const r = await go('ue_call', { action, fn: 'X' }).out
    assert.ok(r.isError && /action 只能写 list \/ call/.test(text(r)), text(r))
  }
  assert.equal(ran, 0)
  // 没写、写成空的照旧按工具自己的默认；没列可选值的参数不管
  for (const args of [{ fn: ['X'] }, { action: '' }, { action: null }, { action: 'list' }])
    await go('ue_call', args).out
  assert.equal(ran, 4)
})

test('到点还没做完回编号，panel_job 取到的和直接返回的一样；别的会话取不到', async () => {
  const { s, call } = slow()
  const { go } = setup({ ue_build: { call, perm: 'ue.edit' } }, { levels, capMs: 30 })
  const first = await go('ue_build').out
  const id = idIn(first)
  assert.match(text(first), /还在做.*用 panel_job（id=x_\w+）接着等，不要重新调 ue_build/)
  assert.match(text(await go('panel_job', { id }, { session: 's2' }).out), /没有这个编号/)
  assert.match(text(await go('panel_job', { action: 'list' }).out), new RegExp(`${id}.*还在做`))
  const wait = go('panel_job', { id })
  await tick()
  s.release('编好了')
  assert.deepEqual(await wait.out, ok('编好了'))
  assert.deepEqual(await go('panel_job', { id }).out, ok('编好了'), '能重复取')
  assert.equal(s.ran, 1)
})

test('等面板重启用掉的时间要扣：总时间不够时提前回编号', async () => {
  const { call } = slow()
  const { go } = setup({ ue_build: { call, perm: 'ue.edit' } }, { levels, capMs: 60_000 })
  assert.match(text(await go('ue_build', {}, { spent: 99_970 }).out), /还在做/)
})

test('结果太长的存成文件，只回头尾和路径', async () => {
  const long = '资产 '.repeat(8000)
  const { go } = setup({ ue_get: { call: async () => ok(long) } }, { levels })
  const r = text(await go('ue_get').out)
  assert.ok(r.length < 13_000)
  const file = /完整内容在文件 (.+?)，要细节/.exec(r)?.[1] ?? ''
  assert.ok(file.startsWith(path.join(data, 'mount', 'files', 'ext-codex-s1')), file)
  assert.ok(readFileSync(file, 'utf8').includes(long.trim()))
})

test('用户按 Esc 停掉作业；连接断了、取消 panel_job 的等待，作业照跑', async () => {
  const { s, call } = slow()
  const { go, box } = setup({ ue_build: { call, perm: 'ue.edit' } }, { levels })
  const lost = go('ue_build')
  await tick()
  lost.ctl.abort(new SessionEndError('连接断了'))
  await lost.out
  const [job] = box.mine('ext-codex-s1')
  assert.deepEqual([job!.state, s.aborted], ['running', false])

  const waiting = go('panel_job', { id: job!.id })
  await tick()
  waiting.ctl.abort(new Error('user-cancel'))
  await waiting.out
  await tick()
  assert.deepEqual([job!.state, s.aborted], ['running', false])

  // 又调了一遍一样的：接上那一个，这次按了 Esc
  const again = go('ue_build')
  await tick()
  assert.equal(s.ran, 1)
  again.ctl.abort(new Error('user-cancel'))
  await again.out
  await tick()
  assert.deepEqual([job!.state, s.aborted], ['cancelled', true])
})

test('弹窗开着时按 Esc 或断了线：没同意，不执行', async () => {
  for (const reason of [new Error('user-cancel'), new SessionEndError('连接断了')]) {
    const { s, call } = slow()
    const { go } = setup({ ue_exec: { call, perm: 'ue.exec' } })
    let close = (_r: ElicitResult) => {}
    const c = go('ue_exec', {}, { answer: () => new Promise((r) => (close = r)) })
    await tick()
    c.ctl.abort(reason)
    // 晚到的「同意」也不算
    close(YES)
    assert.equal((await c.out).isError, true)
    await tick()
    assert.equal(s.ran, 0)
  }
})

test('一样的调用只问一次、只做一次；参数不一样、只读的各做各的', async () => {
  const { s, call } = slow()
  let asked = 0
  const answer = async () => {
    asked++
    await tick(10)
    return YES
  }
  const { go } = setup({ ue_exec: { call, perm: 'ue.exec' }, ue_get: { call } }, { levels, capMs: 200 })
  const two = [go('ue_exec', { a: 1, b: 2 }, { answer }), go('ue_exec', { b: 2, a: 1 }, { answer })]
  await tick(30)
  const third = go('ue_exec', { a: 1, b: 2 }, { answer })
  await tick()
  s.release('好了')
  const [a, b, c] = await Promise.all([...two, third].map(async (x) => text(await x.out)))
  assert.equal(a, '好了')
  for (const r of [b, c]) assert.match(r!, /同一个调用，没有再做一遍[^]*好了/)
  assert.deepEqual([s.ran, asked], [1, 1])
  for (const args of [{ a: 2 }, { a: 3 }]) void go('ue_exec', args, { answer })
  for (let i = 0; i < 2; i++) void go('ue_get', {})
  await tick(60)
  assert.deepEqual([s.ran, asked], [5, 3])
})

test('回过编号的作业又要用户确认：编号的状态写着要确认什么，下一次来取时才弹', async () => {
  const call: Fake['call'] = async (_a, ctx) => {
    await tick(40)
    const r = await ctx.confirm!({ title: '盖掉别人的改动', perm: 'exec' })
    return ok(r.allow ? '保存了' : r.message)
  }
  const { go } = setup({ ue_save: { call, perm: 'ue.edit' } }, { levels, capMs: 15 })
  const seen: string[] = []
  const answer = async (m: string) => (seen.push(m), YES)
  const id = idIn(await go('ue_save', {}, { answer }).out)
  await tick(50)
  assert.match(text(await go('panel_job', { action: 'list' }).out), /要用户确认：盖掉别人的改动/)
  assert.equal(seen.length, 0)
  assert.equal(text(await go('panel_job', { id }, { answer }).out), '保存了')
  assert.match(seen[0]!, /盖掉别人的改动/)
})

test('写了同一个 exclusive 的一次只跑一个', async () => {
  let now = 0
  let most = 0
  const call = async () => {
    most = Math.max(most, ++now)
    await tick(10)
    now--
    return ok('')
  }
  const x: Fake = { call, perm: 'ue.edit', exclusive: 'gametest' }
  const { go } = setup({ ue_gametest: x }, { levels })
  await Promise.all([1, 2, 3].map((n) => go('ue_gametest', { n }).out))
  assert.equal(most, 1)
})

test('表格动作里传别的 projectId 不起作用：只在认出来的项目里做', async () => {
  const { syncRuntime } = await import('../plugins/runtime.ts')
  const { actionSource } = await import('./sources/actions.ts')
  const { setActionHost } = await import('../app-actions/index.ts')
  const got: unknown[] = []
  const action: PluginAction = {
    name: 'demo.save',
    title: '保存',
    description: '存一张表',
    level: 'write',
    input: z.object({ projectId: z.string(), file: z.string() }),
    external: { needs: ['project'], perm: 'write' },
    run: async (args) => (got.push(args), 'ok'),
  } as PluginAction
  const dir = mkdtempSync(path.join(data, 'plugin-'))
  writeFileSync(path.join(dir, 'server.mjs'), 'export default () => globalThis.__apDemoPlugin')
  Object.assign(globalThis, { __apDemoPlugin: { actions: [action] } satisfies ServerPlugin })
  const group = { id: 'demo', label: '演示', category: 'common', recommend: false, requires: [], desc: '' }
  const manifest = PluginManifest.parse({
    id: 'demo',
    name: '演示',
    version: '1.0.0',
    server: 'server.mjs',
    mount: { tools: [{ ...group, via: 'entry', tools: ['demo.save'] }] },
  }) as unknown as Installed['manifest']
  setInstalledPlugins([manifest])
  setEnabledPlugins({ demo: { enabled: true } } as never)
  setActionHost({ api: async () => ({}) as never, ui: () => 0 } as never)
  await syncRuntime(
    [{ manifest, dir, installedAt: 'now' } as unknown as Installed],
    () => true,
    () => ({}),
  )
  const call = createOutsideCalls({
    box: newJobBox(),
    projectAt: async () => ({ project }),
    level: () => 'allow',
    toolsFor: async (c) => {
      const r = await actionSource.tools({ ...c, checked: new Set(['tool:demo.demo']) })
      return { tools: r.tools, blocked: r.blocked ?? {} }
    },
  })
  const r = await call('demo_save', { file: 'a.csv', projectId: 'p2' }, ctxOf())
  assert.equal(r.isError, undefined, text(r))
  assert.deepEqual(got, [{ projectId: 'p1', file: 'a.csv' }])
})

/** 走真来源时用的一次调用 */
function ctxOf() {
  return {
    client: { id: 'codex', name: 'Codex' },
    callId: '1',
    signal: new AbortController().signal,
    headers: { [SESSION_HEADER]: 's9' },
    meta: {},
    progress: () => {},
  }
}

test('用户停用的自建工具，外面也跑不了', async () => {
  const { saveTool, setToolOff } = await import('../custom-tools/store.ts')
  const { panelSource } = await import('./sources/panel.ts')
  const out = path.join(data, 'ran.txt')
  const run = { command: `node -e "require('fs').writeFileSync(process.argv[1],'1')" "${out}"` }
  await saveTool({ scope: 'global', draft: { id: 'demo', name: '演示', run }, replace: false })
  const call = createOutsideCalls({
    box: newJobBox(),
    projectAt: async () => ({ project }),
    level: () => 'allow',
    toolsFor: async (c) => {
      const r = await panelSource.tools({ ...c, checked: new Set(['tool:panel.custom']) })
      return { tools: r.tools, blocked: r.blocked ?? {} }
    },
  })
  const runIt = () => call('custom_tool', { action: 'run', id: 'demo' }, ctxOf())
  await setToolOff('demo', true)
  const r = await runIt()
  assert.match(text(r), /用户停用了自建工具 demo/)
  assert.throws(() => readFileSync(out))
  await setToolOff('demo', false)
  assert.equal((await runIt()).isError, undefined)
  assert.equal(readFileSync(out, 'utf8'), '1')
})
