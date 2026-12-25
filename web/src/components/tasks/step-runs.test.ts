import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { TaskMessage } from '@shared/schema'
import { stepRuns } from './step-runs'

const msg = (id: string, step: string, over: Partial<TaskMessage> = {}): TaskMessage => ({
  id,
  role: 'agent',
  agentId: 'a',
  step,
  text: id,
  tools: [],
  at: '2026-12-25T10:00:00.000Z',
  ...over,
})
const ids = (msgs: TaskMessage[]) => stepRuns(msgs).map((r) => r.msgs.map((m) => m.id).join(','))

// 并行节点消息交错时，自动允许的记录曾自成一段：画出只有标题的空卡片，B 的输出也被切成两张
test('stepRuns：自动允许的记录不成段、不切断别的节点；按之前的拒绝处理的照样留着', () => {
  const grant = { via: 'safe', label: '', title: 'npm run build' } as const
  const auto = msg('n1', 'main/a', { role: 'system', grant })
  const denied = msg('n2', 'main/a', { role: 'system', grant: { ...grant, via: 'rule', denied: true } })
  const [a, b1, b2] = [msg('a1', 'main/a'), msg('b1', 'main/b'), msg('b2', 'main/b')]
  assert.deepEqual(ids([a, b1, auto, b2]), ['a1', 'b1,b2'])
  assert.deepEqual(ids([a, b1, denied, b2]), ['a1', 'b1', 'n2', 'b2'])
})
