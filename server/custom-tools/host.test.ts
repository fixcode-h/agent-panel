// 插件用的自建工具入口（server/custom-tools/host.ts）：只列项目工具；起工具时按参数展开、进程输出由调用方接；参数不对、工具不在直接报错
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { fakeP4Workspace, noFakeP4 } from '../vcs/fixtures/fake-p4.ts'

process.env.AGENT_PANEL_DATA = mkdtempSync(path.join(tmpdir(), 'ctool-host-'))
const { initProjectData } = await import('../project-data/index.ts')
const { projectTools, spawnProjectTool } = await import('./host.ts')
const { GLOBAL_TOOLS_DIR, removeTool, saveTool } = await import('./store.ts')
const { checkoutWrites } = await import('./checkout.ts')

const tool = (id: string, extra: Record<string, unknown> = {}) =>
  JSON.stringify({ id, name: `工具 ${id}`, run: { command: 'echo {{filelist}}' }, ...extra })

test('列项目工具（不含全局的），起工具时按参数展开并交回进程', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'ctool-host-proj-'))
  initProjectData({
    getProject: async (id) => (id === 'p1' ? ({ id, path: dir } as never) : undefined),
    docRoot: async () => undefined,
  })
  const tools = path.join(dir, 'docs', 'AgentPanel', 'Tools')
  mkdirSync(tools, { recursive: true })
  writeFileSync(
    path.join(tools, 'lua-inc.json'),
    tool('lua-inc', {
      params: [{ name: 'filelist', type: 'path', required: true }],
      output: { errorPattern: '(?<file>\\S+):(?<line>\\d+): (?<msg>.*)' },
    }),
  )
  writeFileSync(path.join(tools, 'broken.json'), '{')
  mkdirSync(GLOBAL_TOOLS_DIR, { recursive: true })
  writeFileSync(path.join(GLOBAL_TOOLS_DIR, 'only-here.json'), tool('only-here'))

  const r = await projectTools('p1')
  assert.deepEqual(
    r.tools.map((x) => x.id),
    ['lua-inc'],
  )
  assert.equal(r.tools[0].params[0].name, 'filelist')
  assert.match(r.tools[0].errorPattern ?? '', /<msg>/)
  assert.equal(r.broken.length, 1)

  const s = await spawnProjectTool('p1', 'lua-inc', { filelist: 'Saved/list.txt' }, { source: 'test', title: 't' })
  assert.match(s.line, /Saved\/list\.txt/)
  let out = ''
  s.child.stdout?.on('data', (d: Buffer) => (out += d.toString()))
  const code = await new Promise((res) => s.child.on('close', res))
  assert.equal(code, 0)
  assert.match(out, /Saved\/list\.txt/)

  await assert.rejects(spawnProjectTool('p1', 'lua-inc', {}, { source: 'test', title: 't' }), /缺参数 filelist/)
  await assert.rejects(spawnProjectTool('p1', 'only-here', {}, { source: 'test', title: 't' }), /没有 id 为 only-here/)
})

test('项目工具跑完通知订阅的插件，全局工具不通知，退订后不再收到', async () => {
  const { onProjectToolRun, noteProjectToolRun } = await import('./host.ts')
  const { noteRun } = await import('./store.ts')
  const got: string[] = []
  const off = onProjectToolRun((e) => got.push(`${e.projectId}:${e.id}:${e.ok}`))
  noteProjectToolRun('p1', 'lua-inc', { ok: true, ms: 10 })
  noteRun('global', 'only-here', undefined, { at: '', ok: true, ms: 1, summary: '' })
  off()
  noteProjectToolRun('p1', 'lua-inc', { ok: false, ms: 10 })
  assert.deepEqual(got, ['p1:lua-inc:true'])
})

test('输出日志写不进文件时工具照常跑完，不把没写全的日志路径交给 Agent', async () => {
  const { execute, prepare } = await import('./run.ts')
  const { CustomTool } = await import('../../shared/custom-tools/schema.ts')
  const cwd = mkdtempSync(path.join(tmpdir(), 'ctool-log-'))
  // id 里带一层不存在的目录：日志文件打不开，和磁盘满、没权限走同一条路
  const t = { ...CustomTool.parse(JSON.parse(tool('log', { run: { command: 'echo hi' } }))), id: 'nope/log' }
  const { result } = await execute(t, await prepare(t, {}, { projectRoot: cwd, scope: 'test' }), {})
  assert.equal(result.ok, true)
  assert.match(result.tail.join('\n'), /hi/)
  assert.equal(result.logFile, undefined)
})

test(
  'P4 工作区里：删掉的项目工具又存一次记成改动，没记上时带一句说明；工具要写的文件名带 @ 也签得出来',
  { skip: noFakeP4 },
  async () => {
    const ws = fakeP4Workspace()
    initProjectData({
      getProject: async (id) => (id === 'p4' ? ({ id, path: ws.root } as never) : undefined),
      docRoot: async () => undefined,
    })
    const rel = 'docs/AgentPanel/Tools/gen.json'
    ws.inDepot(rel, 'out/icon@2x.txt')
    const draft = { id: 'gen', name: '生成', run: { command: 'echo' } } as never
    assert.deepEqual(await removeTool('p4', 'project', 'gen'), { ok: true, info: '' })
    assert.equal(ws.opened()[rel], 'delete')
    assert.equal((await saveTool({ projectId: 'p4', scope: 'project', draft, replace: false })).untracked, undefined)
    assert.equal(ws.opened()[rel], 'edit')
    assert.equal(await checkoutWrites(ws.root, ['out/icon@2x.txt']), 'P4 已签出 1 个文件到默认 changelist')
    ws.patch({ down: true })
    const saved = await saveTool({ projectId: 'p4', scope: 'project', draft, replace: true })
    assert.match(saved.untracked ?? '', /P4.*Connect to server failed/)
    assert.match((await removeTool('p4', 'project', 'gen')).info, /P4.*Connect to server failed/)
  },
)
