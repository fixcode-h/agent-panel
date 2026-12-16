import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'

process.env.AGENT_PANEL_DATA = mkdtempSync(path.join(tmpdir(), 'mcp-run-'))
const { saveProjectMcp, loadProjectMcp } = await import('./file.ts')
const { projectMcpForRun } = await import('./run.ts')
const { writeJsonAtomic, dataPath } = await import('../store.ts')

const sv = (name: string) => ({
  name,
  transport: 'stdio' as const,
  command: 'x',
  args: [],
  env: {},
  url: '',
  headers: {},
})

test('每轮带的 MCP 库条目：全局的都带（没有项目也带），按项目的只带项目打开了的；老文件没写生效方式的当按项目', async () => {
  await saveProjectMcp({
    g: { server: sv('g'), clis: ['claude'], activation: 'global' },
    p: { server: sv('p'), clis: ['claude'], activation: 'project' },
  })
  const names = async (mcp?: string[]) =>
    (await projectMcpForRun(mcp ? { capabilities: { mcp } as never } : undefined)).map((e) => e.server.name).sort()
  assert.deepEqual(await names(), ['g'])
  assert.deepEqual(await names([]), ['g'])
  assert.deepEqual(await names(['p']), ['g', 'p'])
  // 三期之前的文件：只存按项目的条目，没有 activation 字段
  await writeJsonAtomic(dataPath('config/mcp-library.json'), { servers: { old: { server: sv('old'), clis: [] } } })
  assert.equal((await loadProjectMcp()).old.activation, 'project')
  assert.deepEqual(await names(), [])
})
