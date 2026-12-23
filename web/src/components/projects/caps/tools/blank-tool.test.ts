// 新建自建工具：空白草稿、还不能存的原因
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { ToolEntry } from '@shared/custom-tools/schema'
import { blankTool, saveProblems } from './blank-tool'

test('新建：名字、id、命令依次提示；id 撞了同一处已有的要换；改已有的工具不查 id', () => {
  const d = blankTool()
  assert.deepEqual([d.id, d.name, d.run.command, d.effect, d.confirm], ['', '', '', 'write', false])
  assert.match(saveProblems(d, [])[0]!, /中文名/)
  const named = { ...d, name: '查端口', id: 'Ports' }
  assert.match(saveProblems(named, [])[0]!, /小写字母/)
  const taken = [{ scope: 'global', file: 'ports.json', tool: { ...named, id: 'ports' } }] as ToolEntry[]
  assert.match(saveProblems({ ...named, id: 'ports' }, taken)[0]!, /已经有 id 为 ports 的工具/)
  const ready = { ...named, id: 'ports-2', run: { ...d.run, command: 'ss -ltn' } }
  assert.deepEqual(saveProblems(ready, taken), [])
  assert.deepEqual(saveProblems({ ...ready, id: 'ports' }), [])
  assert.match(saveProblems({ ...ready, run: { ...ready.run, command: '' } }, taken)[0]!, /还没写命令/)
})
