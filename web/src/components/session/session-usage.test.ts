/** 会话栏「上下文」和输入框下的圆环看哪一份用量。运行：npm run test:unit */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { Task } from '@shared/schema'
import { convUsage, sessionUsage } from './session-usage'

const msg = (agentId: string, more: object = {}) => ({
  id: agentId,
  role: 'agent',
  agentId,
  step: '',
  tools: [],
  ...more,
})
const task = (messages: object[], agents: object) =>
  ({ mode: 'chat', messages, steps: [], usage: { agents } }) as unknown as Task

test('不用角色的对话（用量记在空串名下）照样有上下文；换过角色的看最后回复的那个，子任务的回复不算', () => {
  const plain = task([msg('', { role: 'user' }), msg('')], { '': { context: 7 } })
  assert.equal(sessionUsage(plain)?.usage.context, 7)

  const swapped = task([msg('a'), msg(''), msg('kid', { step: 's1' })], {
    a: { context: 1 },
    '': { context: 2 },
    kid: { context: 3 },
  })
  assert.deepEqual(convUsage(swapped), { agentId: '', usage: { context: 2 } })
  // 系统说明也不带角色：不能当成「无角色」在答话
  assert.equal(convUsage(task([msg('a'), msg('', { role: 'system' })], { '': {}, a: { context: 1 } }))?.agentId, 'a')
  assert.equal(convUsage(task([], {})), null, '还没回复过')
})
