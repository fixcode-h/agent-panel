/**
 * 执行位和存储用的是同一份任务：执行中别处改的（改名、置顶、开独立分支）和这一轮改的互相不盖；
 * 被放弃的那一轮回过神来接着改，碰不到新的一轮；没开起来的一轮不留下「执行中」和半截消息。
 * 运行：npx tsx --test server/tasks/slot.test.ts
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import type { Task as TaskT, TaskMessage as MessageT } from '../../shared/schema.ts'
import type { Live } from './types.ts'

process.env.AGENT_PANEL_DATA = mkdtempSync(path.join(tmpdir(), 'slot-'))
const { createTaskStore } = await import('./store.ts')
const { createSlots, keepRunState, keepTurn } = await import('./slot.ts')
const { TaskData, TaskMessage } = await import('../../shared/schema.ts')

const msg = (id: string, role: MessageT['role'] = 'user') =>
  TaskMessage.parse({ id, role, text: id, at: '2026-01-01T00:00:00.000Z' })

async function rig(over: Partial<TaskT> = {}) {
  const store = createTaskStore()
  const live = new Map<string, Live>()
  const task = await store.create(
    TaskData.parse({ projectId: '', title: '原标题', mode: 'chat', status: 'done', messages: [msg('u1')], ...over }),
  )
  return { store, live, id: task.id, ...createSlots(live, store) }
}
type Rig = Awaited<ReturnType<typeof rig>>
const get = async (r: Rig) => (await r.store.get(r.id))!
/** 看盘上的：换一个存储再读 */
const reread = async (r: Rig) => {
  await r.store.flushAll()
  return (await createTaskStore().get(r.id))!
}

test('执行中别处改了几个字段：这一轮落盘不会盖回去', async () => {
  const r = await rig()
  const { value: entry } = r.reserve(await get(r))
  entry.task.status = 'running'
  await r.store.updateMeta(r.id, { pinned: true, title: '用户改名' })
  entry.task.messages.push(msg('a1', 'agent'))
  await r.store.update(r.id, entry.task)
  for (const x of [entry.task, await get(r), await reread(r)]) {
    assert.equal(x.title, '用户改名')
    assert.equal(x.pinned, true)
    assert.equal(x.status, 'running')
    assert.deepEqual(
      x.messages.map((m) => m.id),
      ['u1', 'a1'],
    )
  }
})

test('有一处取出来还在等，中途开了新的一轮又说了话：等完写回，这一轮的消息和状态都在', async () => {
  const r = await rig()
  // 开独立分支、查用量这类：取出来之后要等一会儿才写回
  const waiting = await get(r)
  const { value: entry } = r.reserve(await get(r))
  entry.task.status = 'running'
  entry.task.messages.push(msg('u2'), msg('a2', 'agent'))
  await r.store.update(r.id, entry.task)
  waiting.pinned = true
  await r.store.update(r.id, waiting)
  // 这一轮接着跑：它手里那份也看得到刚写的
  assert.equal(entry.task.pinned, true)
  entry.task.messages.push(msg('a3', 'agent'))
  await r.store.update(r.id, entry.task)
  const last = await reread(r)
  assert.equal(last.pinned, true)
  assert.equal(last.status, 'running')
  assert.deepEqual(
    last.messages.map((m) => m.id),
    ['u1', 'u2', 'a2', 'a3'],
  )
})

test('传进来的是纠正过的一份（盘上残留的执行中当已停止）：以它为准，执行位上仍是内存里那一份', async () => {
  const r = await rig({ status: 'running' })
  const held = await get(r)
  const { value: entry } = r.reserve({ ...held, status: 'stopped' })
  assert.equal(entry.task, held)
  assert.equal(entry.task.status, 'stopped')
})

test('放弃卡住的执行：那一轮之后接着改手里的对象、又写回，新的一轮不受影响', async () => {
  const r = await rig()
  const { value: old } = r.reserve(await get(r))
  old.task.status = 'running'
  await r.store.update(r.id, old.task)
  const kept = r.store.detach(old.task)
  kept.status = 'stopped'
  r.release(old)
  await r.store.update(r.id, kept)
  const { value: next, fresh } = r.reserve(await get(r))
  assert.ok(fresh)
  assert.equal(next.task, kept)
  next.task.status = 'running'
  next.task.messages.push(msg('u2'))
  // 引擎这时才回过神来
  old.task.status = 'failed'
  old.task.messages.push(msg('late', 'agent'))
  assert.equal(await r.store.update(r.id, old.task), next.task, '写回不认，交回现在那一份')
  await r.store.update(r.id, next.task)
  const last = await reread(r)
  assert.equal(last.status, 'running')
  assert.deepEqual(
    last.messages.map((m) => m.id),
    ['u1', 'u2'],
  )
})

test('没开起来的一轮：执行中的标记还原，自己加的消息拿掉、去掉的说明放回，等的时候别处记的留着', async () => {
  const r = await rig({ messages: [msg('u1'), { ...msg('note', 'system'), transient: true }], resolved: true })
  const { value: entry } = r.reserve(await get(r))
  const tk = entry.task
  const undoTurn = keepTurn(tk, ['resolved'])
  tk.messages.pop()
  tk.resolved = false
  tk.messages.push(msg('mine'))
  const undoRun = keepRunState(tk)
  Object.assign(tk, { status: 'running', working: true, runStartedAt: '2026-01-02T00:00:00.000Z' })
  // 等的时候别处记进来一条，还改了名
  tk.messages.push(msg('other', 'system'))
  await r.store.updateMeta(r.id, { title: '用户改名' })
  undoRun()
  undoTurn(['mine'])
  assert.deepEqual(
    tk.messages.map((m) => m.id),
    ['u1', 'note', 'other'],
  )
  assert.deepEqual([tk.status, tk.working, tk.runStartedAt, tk.resolved], ['done', false, '', true])
  assert.equal(tk.title, '用户改名')
})
