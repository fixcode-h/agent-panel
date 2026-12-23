/**
 * 撤回到某条消息：这条之后开的子对话停下并归档。停它们、算改动都要等，等的时候父对话又被别的消息叫起来的，
 * 这次撤不了：子对话不能已经归档掉，提示里也要说清停了几个。
 * 运行：npx tsx --test server/tasks/rewind.test.ts
 */
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import type { Task as TaskT, TaskMessage as MessageT } from '../../shared/schema.ts'
import type { TasksScope } from './scope.ts'
import type { Live } from './types.ts'

process.env.AGENT_PANEL_DATA = mkdtempSync(path.join(tmpdir(), 'agent-panel-rewind-'))
const { createTaskStore } = await import('./store.ts')
const { createSlots } = await import('./slot.ts')
const { historyRoutes } = await import('./routes/actions/history.ts')
const { TaskData, TaskMessage } = await import('../../shared/schema.ts')
const { setLang } = await import('../../shared/i18n.ts')
setLang('zh')

const msg = (id: string, at: string, role: MessageT['role'] = 'user') =>
  TaskMessage.parse({ id, role, text: id, at: `2026-01-01T00:0${at}:00.000Z` })

async function rig() {
  const store = createTaskStore()
  const live = new Map<string, Live>()
  const conv = (over: Partial<TaskT>) =>
    store.create(TaskData.parse({ projectId: '', title: '对话', mode: 'chat', status: 'done', ...over }))
  const task = await conv({
    messages: [msg('u1', '0'), msg('a1', '1', 'agent'), msg('u2', '2'), msg('a2', '3', 'agent')],
  })
  const kids = [await conv({ parentTaskId: task.id }), await conv({ parentTaskId: task.id })]
  const slots = createSlots(live, store)
  const s = {
    live,
    store,
    ...slots,
    stopTree: async (id: string) => void live.delete(id),
    bad: (c: { json: (x: unknown, n: number) => Response }, error: string, n = 400) => c.json({ error }, n),
  } as unknown as TasksScope
  const kid = async (i: number) => (await store.get(kids[i].id))!
  // 第一个子对话还在跑，第二个早就停着
  slots.reserve(await kid(0))
  const app = historyRoutes(s)
  const rewind = async () => {
    const r = await app.request(`/${task.id}/rewind`, { method: 'POST', body: JSON.stringify({ messageId: 'u2' }) })
    return { status: r.status, body: (await r.json()) as { error?: string; ok?: boolean } }
  }
  return { s, id: task.id, kid, rewind, texts: async () => (await store.get(task.id))!.messages.map((m) => m.text) }
}

test('撤回时后面开的子对话停下并归档', async () => {
  const r = await rig()
  assert.equal((await r.rewind()).body.ok, true)
  assert.deepEqual(await r.texts(), ['u1', 'a1'])
  assert.deepEqual([(await r.kid(0)).archived, (await r.kid(1)).archived], [true, true])
})

test('停子对话时父对话又开始执行：不撤也不归档，提示说清停下了几个；再撤一次照常', async () => {
  const r = await rig()
  const stop = r.s.stopTree
  r.s.stopTree = async (id, why) => {
    await stop(id, why)
    r.s.reserve((await r.s.store.get(r.id))!)
  }
  const first = await r.rewind()
  assert.equal(first.status, 409)
  assert.match(first.body.error!, /对话没有撤回[^]*1 个子对话已经停下/)
  assert.deepEqual(await r.texts(), ['u1', 'a1', 'u2', 'a2'])
  assert.deepEqual([!!(await r.kid(0)).archived, !!(await r.kid(1)).archived], [false, false])

  // 父对话还在执行时再点：一个子对话都不碰
  let stopped = 0
  r.s.stopTree = async () => void stopped++
  assert.equal((await r.rewind()).status, 409)
  assert.equal(stopped, 0)
  r.s.live.clear()
  assert.equal((await r.rewind()).body.ok, true)
  assert.equal((await r.kid(1)).archived, true)
})
