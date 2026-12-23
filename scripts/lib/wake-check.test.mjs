import assert from 'node:assert/strict'
import test from 'node:test'
import { wakeErrors } from './wake-check.mjs'

test('直接调 followUp 开新一轮要写明原因：注释、测试、定义它的文件不算', () => {
  const repo = {
    'server/tasks/run.ts': 'async function followUp(id) {}\nawait followUp(id)',
    'server/tasks/wake-conv.ts': 'await s.followUp(id)',
    'server/tasks/new-thing.ts': '// 不要直接 followUp(id)\nawait s.followUp(id, { text })',
    'server/tasks/send.ts': '// follow-up-ok: 用户自己发的消息\nawait s.followUp(id)',
    'server/tasks/empty.ts': '// follow-up-ok:\nawait s.followUp(id)',
    'server/tasks/x.test.ts': 's.followUp(id)',
    'web/src/a.ts': 'followUp(id)',
  }
  const errors = wakeErrors(Object.keys(repo), (f) => repo[f])
  assert.deepEqual(
    errors.map((e) => e.split(' ')[0]),
    ['server/tasks/new-thing.ts:2', 'server/tasks/empty.ts:2'],
  )
})
