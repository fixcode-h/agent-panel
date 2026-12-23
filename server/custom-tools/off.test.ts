// 停用全局自建工具：Agent 看不到、调不了，文件留着；带进项目时不带这个标记
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import type { TaskRequest } from '../../shared/schema.ts'

process.env.AGENT_PANEL_DATA = mkdtempSync(path.join(tmpdir(), 'tool-off-'))
const { copyTool, findTool, saveTool, setToolOff } = await import('./store.ts')
const { customToolsFor } = await import('./agent.ts')
const { initProjectData } = await import('../project-data/index.ts')
const { replies } = await import('../exec/panel-requests.ts')

const project = mkdtempSync(path.join(tmpdir(), 'tool-off-project-'))
initProjectData({
  getProject: async (id) => (id === 'p' ? ({ id, path: project } as never) : undefined),
  docRoot: async () => undefined,
})
const ctx = {
  task: { title: '查端口', messages: [] },
  signal: new AbortController().signal,
  newId: () => 'm1',
  changed: () => {},
} as never

test('停用后不进清单也跑不了，说清是用户关的；重新启用照旧能跑，不算新版本', async () => {
  const draft = { id: 'say-hi', name: '打招呼', run: { command: 'echo hi' }, effect: 'read' }
  await saveTool({ scope: 'global', draft, replace: false })
  const before = await customToolsFor(ctx, {}, new Set())
  assert.deepEqual(
    before.tools?.map((x) => x.name),
    ['tool_say_hi'],
  )
  await setToolOff('say-hi', true)
  // 这一轮开始时还在清单里、中途被停用：真调过来也不执行
  const r = await before.call({ action: 'run', id: 'say-hi' }, {})
  assert.equal(r.error, true)
  assert.match(r.text, /用户停用了自建工具 say-hi「打招呼」，没有执行/)
  const off = await customToolsFor(ctx, {}, new Set())
  assert.deepEqual([off.hint, off.tools], ['', []])
  assert.match((await off.call({ action: 'list' }, {})).text, /用户停用了、现在不能用：say-hi「打招呼」/)

  await setToolOff('say-hi', false)
  assert.match((await off.call({ action: 'run', id: 'say-hi' }, {})).text, /hi/)
  const e = await findTool(undefined, 'say-hi', 'global')
  assert.equal(e?.tool?.version, 1)
  assert.equal('off' in e!.tool!, false)
  await assert.rejects(setToolOff('nope', true), /nope/)
})

test('停用着的全局工具复制到项目：项目里那份是能用的（项目工具没有地方开回来）', async () => {
  await saveTool({
    scope: 'global',
    draft: { id: 'ports', name: '查端口', run: { command: 'echo 1' } },
    replace: false,
  })
  await setToolOff('ports', true)
  const copied = await copyTool('p', 'global', 'ports', 'project', false)
  assert.equal(copied.tool?.off, undefined)
  const names = (await customToolsFor(ctx, { projectId: 'p' }, new Set())).tools?.map((x) => x.name)
  assert.ok(names?.includes('tool_ports'))
  // 反过来移回全局：全局那份停用着就还是停用，返回里带着标记，页面靠它提醒（项目那份已经没了）
  const back = await copyTool('p', 'project', 'ports', 'global', true)
  assert.equal(back.tool?.off, true)
  assert.equal(await findTool('p', 'ports', 'project'), undefined)
})

test('Agent 更新停用着的全局工具：保存弹窗标出来，存完还是停用，回执说清现在用不了', async () => {
  const draft = { id: 'clean-log', name: '清日志', run: { command: 'echo old' }, effect: 'read' }
  await saveTool({ scope: 'global', draft, replace: false })
  await setToolOff('clean-log', true)
  let n = 0
  const task = { title: '改清日志', messages: [], requests: [] as TaskRequest[] }
  const c = {
    task,
    signal: new AbortController().signal,
    newId: () => `r${++n}`,
    // 弹窗一出来就替用户点「保存」
    changed: () => {
      const req = task.requests[0]
      if (!req) return
      assert.deepEqual(
        req.customTool?.dups.map((d) => [d.id, d.off]),
        [['clean-log', true]],
      )
      replies.get(req.id)?.({ allow: true, answer: JSON.stringify({ scope: 'global', replace: true }) } as never)
    },
  } as never
  const { call } = await customToolsFor(c, {}, new Set())
  // Agent 在草稿里自己写 off 也不算：停不停用只由用户点
  const r = await call({ action: 'save', draft: { ...draft, run: { command: 'echo new' }, off: false } }, {})
  assert.equal(r.error, undefined)
  assert.match(r.text, /v2/)
  assert.match(r.text, /用户以前停用了它，更新后还是停用/)
  assert.doesNotMatch(r.text, /直接出现在工具清单里/)
  const e = await findTool(undefined, 'clean-log', 'global')
  assert.deepEqual([e?.tool?.run.command, e?.tool?.version, e?.tool?.off], ['echo new', 2, true])
})

test('停用标记只跟着已有的那份走：新建的工具不会一存下来就是停用的', async () => {
  const saved = await saveTool({
    scope: 'global',
    draft: { id: 'fresh-one', name: '新的', run: { command: 'echo 1' }, off: true },
    replace: false,
  })
  assert.equal('off' in saved.tool!, false)
})
