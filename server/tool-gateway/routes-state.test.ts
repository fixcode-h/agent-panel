// 设置「工具路由」页列的几条路（server/tool-gateway/routes-state.ts）：校验那一组只列改完文件后面板真的会自己跑的工具
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'

process.env.AGENT_PANEL_DATA = mkdtempSync(path.join(tmpdir(), 'agent-panel-routes-'))
const { saveTool } = await import('../custom-tools/store.ts')
const { routesOf } = await import('./routes-state.ts')

test('校验只列标了校验的只读工具：导表、查端口这些不会改完文件就自己跑；一个都没有时不出这一组', async () => {
  const save = (draft: Record<string, unknown>) => saveTool({ scope: 'global', draft, replace: false })
  await save({ id: 'export-tables', name: '导表', run: { command: 'python export.py' } })
  await save({ id: 'port', name: '查端口占用', effect: 'read', run: { command: 'netstat -ano' } })
  assert.equal((await routesOf(undefined))('verify'), undefined)
  await save({
    id: 'lua-check',
    name: 'Lua 语法检查',
    effect: 'read',
    params: [{ name: 'file', type: 'path' }],
    run: { command: 'luac -p {{file}}' },
    role: { kind: 'verify', paths: ['**/*.lua'] },
  })
  assert.deepEqual(
    (await routesOf(undefined))('verify')?.map((r) => r.id),
    ['custom_tool:lua-check'],
  )
})
