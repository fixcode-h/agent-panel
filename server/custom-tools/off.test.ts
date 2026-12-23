// 停用全局自建工具：Agent 看不到、调不了，文件留着；带进项目时不带这个标记
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'

process.env.AGENT_PANEL_DATA = mkdtempSync(path.join(tmpdir(), 'tool-off-'))
const { copyTool, findTool, saveTool, setToolOff } = await import('./store.ts')
const { customToolsFor } = await import('./agent.ts')
const { initProjectData } = await import('../project-data/index.ts')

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
})
