/**
 * 撤一个文件、一轮、整个对话三个接口：现在能不能撤是同一份判断。以前撤一轮、撤整个对话只看「在不在回复、有没有步骤在跑」，停下等子任务、
 * 刚占住执行位还没改状态的时候也放行，会和它们抢着写同一批文件。
 * 运行：npx tsx --test server/tasks/routes/actions/undo.test.ts
 */
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import type { Task } from '../../../../shared/schema.ts'
import type { TasksScope } from '../../scope.ts'
import type { Live } from '../../types.ts'

process.env.AGENT_PANEL_DATA = mkdtempSync(path.join(tmpdir(), 'undo-'))
const { createTaskStore } = await import('../../store.ts')
const { createSlots } = await import('../../slot.ts')
const { revertRoutes } = await import('./revert.ts')
const { TaskData } = await import('../../../../shared/schema.ts')
const { setLang } = await import('../../../../shared/i18n.ts')
setLang('zh')

const step = { id: 's1', name: '改代码', kind: 'agent', status: 'running' }
const done = { status: 'done' } as const
const resting = { status: 'running', working: false, awaitingUser: true } as const

/** 对话停在 facts 这个样子、占着执行位时，三个撤销入口各回什么状态码 */
async function ask(facts: object) {
  const store = createTaskStore()
  const live = new Map<string, Live>()
  const tk = await store.create(TaskData.parse({ projectId: '', title: '对话', mode: 'chat', status: 'done' }))
  const s = {
    live,
    store,
    ...createSlots(live, store),
    taskDir: async () => '',
    bad: (c: { json: (x: unknown, n: number) => Response }, error: string, n = 400) => c.json({ error }, n),
  } as unknown as TasksScope
  s.reserve(tk)
  Object.assign(tk as Task, facts)
  const app = revertRoutes(s)
  const post = async (url: string) => {
    const r = await app.request(`/${tk.id}/${url}`, {
      method: 'POST',
      body: JSON.stringify({ path: 'a.txt', msg: 'a1' }),
    })
    return r.status
  }
  return [await post('revert'), await post('turn-revert'), await post('conv-revert')]
}

test('正在执行、停下等子任务、派出的步骤还在跑：三个撤销都不放行', async () => {
  for (const [facts, what] of [
    [done, '刚占住执行位，状态还没改过来'],
    [{ status: 'running', working: true }, '正在回复'],
    [{ status: 'running', working: false, awaitingUser: false }, '停下等子任务'],
    [{ ...resting, steps: [step] }, '答完了，派出的步骤还在跑'],
  ] as const)
    assert.deepEqual(await ask(facts), [409, 409, 409], what)
})

test('答完停在等下一句、进程还留着：三个撤销都放行（这里没有改动可撤，按没有改动回）', async () => {
  assert.deepEqual(await ask(resting), [400, 404, 404])
})
