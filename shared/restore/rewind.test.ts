import assert from 'node:assert/strict'
import test from 'node:test'
import { Task, TaskData, type Task as TaskT, type TaskMessage } from '../schema.ts'
import { forkedTask, markTurn, rewoundTask, turnBefore } from './rewind.ts'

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

test('这一轮快结束时到的话排着等下一轮：不算在这一轮里；停稳后交给进程时拿的是拷贝，也要记到对话里那条上', () => {
  const u2 = msg('u2', 'user', { delivery: { how: 'held', at: '' } })
  const list = [msg('u1', 'user'), msg('a1', 'agent'), u2]
  markTurn(list, list[0], { session: S, id: 't1', end: 'e1' }, 'end')
  assert.deepEqual([list[0].turn?.end, u2.turn], ['e1', undefined], '还没交给 CLI 的那句不占上一轮的位置')
  // 接着交给同一个进程（heldMessage 给的是一份拷贝，正文可能是合并过的）
  u2.delivery = { how: 'wait', at: '' }
  list.push(msg('a2', 'agent'), msg('u3', 'user'))
  markTurn(list.slice(0, 4), { ...u2, text: '合并过的正文' }, { session: S, id: 't2', end: 'e2' }, 'end')
  assert.equal(u2.turn?.end, 'e2')
  assert.equal(turnBefore({ messages: list }, 4).through?.end, 'e2', '撤回第三句时第二句还在会话里')
})

test('面板引出的一轮一个字没回就失败了：上一条记过的位置还有效，不能换成空的', () => {
  for (const fork of ['end', 'turn', 'before'] as const) {
    const job = msg('job', 'system', { panel: 'background' })
    const list = [msg('u1', 'user', { turn: { session: S, id: 't1', end: 'e1' } }), msg('a1', 'agent'), job]
    markTurn(list, job, { session: S, id: '', end: '' }, fork)
    assert.deepEqual(list[0].turn, { session: S, id: 't1', end: fork === 'before' ? '' : 'e1' }, fork)
    // 换了会话的不能留：那是另一个会话里的位置
    markTurn(list, job, { session: 's2', id: '', end: '' }, fork)
    assert.deepEqual(list[0].turn, { session: 's2', id: '', end: '' }, fork)
  }
})

test('撤回过的会话里还留着撤掉的话：再撤一次、从最后分叉都不能整个接回去', () => {
  const at = (id: string, session = S) => ({ turn: { session, id, end: '' } })
  const task = Task.parse({
    ...TaskData.parse({ projectId: '', title: '对话', mode: 'chat', status: 'done' }),
    id: 't',
    createdAt: '2026-12-23T00:00:00.000Z',
    updatedAt: '2026-12-23T00:00:00.000Z',
    messages: [msg('u1', 'user', at('p1')), msg('a1', 'agent'), msg('u2', 'user', at('p2')), msg('a2', 'agent')],
  })
  const once = rewoundTask(task, 2)
  assert.deepEqual([once.rewind?.through?.id, once.rewind?.latest, once.rewind?.cut?.id], ['p1', false, 'p2'])
  // 改好再发：从会话里截开、接到新会话 s2 上，留下的第一句还记着原来的会话
  const again: TaskT = {
    ...once,
    messages: [...once.messages, msg('u2b', 'user', at('q1', 's2')), msg('a2b', 'agent')],
  }
  assert.equal(rewoundTask(again, 2).rewind?.latest, false, '再撤一次')
  // 撤回后还没说新的就分叉，分叉出来的再撤：同一个会话
  assert.equal(forkedTask(once, 0, () => 'x').rewind?.latest, false, '撤回后马上分叉')
  const forked = forkedTask(task, 0, () => 'x')
  const more = {
    ...task,
    ...forked,
    messages: [...forked.messages, msg('v', 'user', at('r1', 's3')), msg('b', 'agent')],
  }
  assert.equal(rewoundTask(more, 2).rewind?.latest, false, '分叉出来的')
  // 撤掉的那条没进过这个会话（没送出去）：会话末尾就是留下的最后一轮，照旧接着用
  const unsent = { ...task, messages: [...task.messages, msg('u3', 'user')] }
  assert.equal(rewoundTask(unsent, 4).rewind?.latest, true)
  assert.equal(task.messages[0].turn?.cut, undefined, '原对话不动')
  // 撤回时截掉、文件还留着的几轮归原对话：带过去的话，新对话没改过的也算它没交出来的
  const child = { unaccepted: 1, cutTurns: [{ id: 'a0', at: '2026-12-23T00:00:00.000Z', turnChanges: { files: [] } }] }
  assert.deepEqual(forkedTask({ ...task, child } as unknown as TaskT, 0, () => 'x').child?.cutTurns, undefined)
})
