/**
 * 给停着的对话发消息，占到执行位之后、CLI 起来之前出错（读不出项目、附件目录建不出来……）：
 * 执行位要让出来，不然对话一直是「正在执行」、再发什么都被拒；错误照实交回，用户那句话留在对话里。
 * 运行：npx tsx --test server/tasks/follow-up.test.ts
 */
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import type { Task as TaskT, TaskMessage } from '../../shared/schema.ts'

const dir = mkdtempSync(path.join(tmpdir(), 'agent-panel-follow-up-'))
process.env.AGENT_PANEL_DATA = dir

const { tasksApi } = await import('./index.ts')
const { createTaskStore } = await import('./store.ts')
const { newTask } = await import('../../shared/task.ts')
const { setLang } = await import('../../shared/i18n.ts')
setLang('zh')

const at = '2026-12-01T00:00:00.000Z'
const line = (id: string, over: Partial<TaskMessage> = {}) =>
  ({ id, role: 'user', agentId: '', step: '', text: id, tools: [], at, ...over }) as TaskMessage
const todo = [{ text: '改接口', status: 'done', agentId: '' }]

/** broken：读项目时抛什么；空的就是没有这个项目 */
function api() {
  const state = { broken: '项目清单读不出来' }
  const empty = { list: async () => [], get: async () => null }
  const projects = {
    list: async () => [],
    get: async () => {
      if (state.broken) throw new Error(state.broken)
      return null
    },
  }
  const a = tasksApi({ agents: empty, workflows: empty, projects, projectCategories: empty } as never)
  a.routes.onError((e, c) => c.json({ error: e.message }, 500))
  return { ...a, state }
}
const make = (id: string, over: Partial<TaskT> = {}) =>
  createTaskStore().create({
    ...newTask({ projectId: 'p1', mode: 'chat', prompt: '开头' } as never, undefined, at, id),
    status: 'stopped',
    stopReason: 'user',
    messages: [line('开头'), line('已中断', { role: 'system', transient: true })],
    todos: todo,
    id,
    ...over,
  } as never)

const post = async (a: ReturnType<typeof api>, id: string, body: object, to = 'messages') => {
  const r = await a.routes.request(`/${id}/${to}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
  return { status: r.status, body: (await r.json()) as { error?: string } }
}
const left = (t: TaskT) => t.messages.map((m) => [m.text, m.delivery?.how ?? ''])

test('读不出项目：报真实原因、让出执行位、改过的还原，用户那句留在对话里标成没送出去，再发一次不会说正在执行', async () => {
  await make('f1', { resolved: true, parentTaskId: 'gone', rootTaskId: 'gone' })
  const a = api()
  for (const text of ['第 1 次', '第 2 次']) {
    const r = await post(a, 'f1', { text, messageId: randomUUID() })
    assert.deepEqual(r, { status: 500, body: { error: '项目清单读不出来' } })
    assert.equal(a.running(), 0)
  }
  const t = (await a.get('f1'))!
  assert.equal(t.status, 'stopped')
  assert.equal(t.resolved, true, '这一轮没开起来，已完成的标记不能丢')
  assert.deepEqual(t.todos, todo)
  assert.deepEqual(left(t), [
    ['开头', ''],
    ['已中断', ''],
    ['第 1 次', 'lost'],
    ['第 2 次', 'lost'],
  ])
  await a.flush()
  assert.deepEqual(left((await createTaskStore().get('f1'))!), left(t), '落了盘，刷新页面也在')
})

test('工作流里展开命令时出错、附件目录建不出来、审查时读不出目录：一样让位', async () => {
  await make('f2', { mode: 'workflow' })
  await make('f3', { projectId: '' })
  const a = api()
  for (let i = 0; i < 2; i++) assert.equal((await post(a, 'f2', { text: '/review' })).body.error, '项目清单读不出来')
  for (let i = 0; i < 2; i++) assert.equal((await post(a, 'f2', {}, 'review')).body.error, '项目清单读不出来')

  // 聊天的工作目录位置上是个文件：建不出目录
  writeFileSync(path.join(dir, 'chats'), '')
  const attachments = [{ name: 'a.txt', path: '/tmp/a.txt', size: 1 }]
  for (let i = 0; i < 2; i++) {
    const r = await post(a, 'f3', { text: '看附件', attachments, messageId: randomUUID() })
    assert.match(r.body.error!, /ENOTDIR|EEXIST/)
  }
  const t = (await a.get('f3'))!
  assert.deepEqual(left(t).at(-1), ['看附件', 'lost'])
  assert.equal(t.messages.at(-1)!.attachments?.[0].path, '/tmp/a.txt', '附件跟着那句话留着')
})
