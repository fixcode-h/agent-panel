import assert from 'node:assert/strict'
import test from 'node:test'
import type { TaskMessage } from '../schema.ts'
import { markTurn, turnBefore } from './rewind.ts'

/**
 * 留着的进程连着处理好几条消息：每条各记自己在 CLI 会话里的位置，撤回、分叉才截得对。
 * 以前只给第一条记、记的还是最后一条的结尾：撤回第二条模型还记得它，撤回第三条前面的全忘了
 */
const msg = (id: string, role: TaskMessage['role'], extra: Partial<TaskMessage> = {}): TaskMessage => ({
  id,
  role,
  agentId: '',
  step: '',
  text: id,
  tools: [],
  at: '2026-12-23T00:00:00.000Z',
  ...extra,
})
const S = 's1'

test('一个进程连着答三条：各记各的；中途插进来的话和前一条同一轮，只有一条带得上位置', () => {
  const list = [msg('u1', 'user')]
  // CLI 每报一次位置就记一次：以最后一次为准
  markTurn(list, list[0], { session: S, id: '', end: 'e0' }, 'end')
  list.push(msg('a1', 'agent'))
  markTurn(list, list[0], { session: S, id: '', end: 'e1' }, 'end')
  const u2 = msg('u2', 'user')
  list.push(u2, msg('a2', 'agent'))
  // 说到一半插话
  const u2b = msg('u2b', 'user')
  list.push(u2b, msg('a2b', 'agent'))
  markTurn(list, u2, { session: S, id: '', end: 'e2' }, 'end')
  const u3 = msg('u3', 'user')
  list.push(u3, msg('a3', 'agent'))
  markTurn(list, u3, { session: S, id: '', end: 'e3' }, 'end')
  assert.deepEqual(
    [list[0], u2, u2b, u3].map((m) => m.turn?.end),
    ['e1', '', 'e2', 'e3'],
  )
  const messages = list
  assert.deepEqual(turnBefore({ messages }, messages.indexOf(u2)).through, { session: S, id: '', end: 'e1' })
  assert.deepEqual(turnBefore({ messages }, messages.indexOf(u3)).through, { session: S, id: '', end: 'e2' })
  // 撤回到插话：不知道截在哪，也不能说前一条就是会话的最后（那样插话还留在会话里）
  const steer = turnBefore({ messages }, messages.indexOf(u2b))
  assert.deepEqual([steer.through?.end, steer.latest], ['', false])
})

test('后台命令的结果引出的一轮算在上一条用户消息那里；Pi 记的是开头那句的 id，后面的不能盖掉它', () => {
  const list = [msg('u1', 'user'), msg('a1', 'agent')]
  const job = msg('job', 'system', { panel: 'background' })
  markTurn(list, list[0], { session: S, id: 'p1', end: 'e1' }, 'end')
  list.push(job, msg('a2', 'agent'))
  markTurn(list, job, { session: S, id: 'p2', end: 'e2' }, 'end')
  assert.equal(list[0].turn?.end, 'e2', '接着往下的内容也在会话里，要一起留着')

  const pi = [msg('u1', 'user'), msg('a1', 'agent')]
  markTurn(pi, pi[0], { session: S, id: 'p1', end: '' }, 'before')
  pi.push(job, msg('a2', 'agent'))
  markTurn(pi, job, { session: S, id: 'p2', end: '' }, 'before')
  assert.equal(pi[0].turn?.id, 'p1', '丢掉这句时要截到它之前')
})

test('旧版本里没记位置的：前一条记的位置信不过，按文字带过去；没被处理的那条不算', () => {
  const at = { session: S, id: '', end: 'e3' }
  const messages = [msg('u1', 'user', { turn: at }), msg('a1', 'agent'), msg('u2', 'user'), msg('a2', 'agent')]
  assert.equal(turnBefore({ messages }, 2).through, null)
  // 最后那条没人答过（没送出去）：前一条的位置照用
  assert.deepEqual(turnBefore({ messages: messages.slice(0, 3) }, 2).through, at)
})
