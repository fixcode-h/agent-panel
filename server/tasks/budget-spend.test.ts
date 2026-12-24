/**
 * 到全局花费上限时停谁：只停正在走供应商的，用账号跑的照跑；停下以后走供应商的对话不再自动开新的一轮。运行：npm run test:unit
 */
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import type { StopReason, Task as TaskT } from '../../shared/schema.ts'
import type { TasksScope } from './scope.ts'

process.env.AGENT_PANEL_DATA = mkdtempSync(path.join(tmpdir(), 'agent-panel-budget-spend-'))
const { ApiConfig } = await import('../../shared/accounts.ts')
const { Task } = await import('../../shared/schema.ts')
const { LedgerRow } = await import('../../shared/spend/ledger.ts')
const { helperKey, helperStops } = await import('../../shared/run/stops.ts')
const { noteRunAt } = await import('../exec/run-key.ts')
const { updateSettings } = await import('../settings.ts')
const { noteSpend } = await import('../usage/ledger.ts')
const { createBudget } = await import('./budget.ts')

const at = '2026-10-01T00:00:00.000Z'
const task = (id: string, more: Partial<TaskT> = {}) =>
  Task.parse({
    id,
    projectId: 'p',
    title: id,
    mode: 'chat',
    status: 'running',
    working: true,
    createdAt: at,
    updatedAt: at,
    ...more,
  })
const runs = (taskId: string, step: string, api: string) =>
  noteRunAt({ taskId, step, key: '', cli: 'claude', model: 'm', api })

test('到全局上限：走供应商的停、账号的照跑；只有子任务走供应商就只停子任务；停在等下一句的只收掉进程', async () => {
  const tasks = [
    task('api'),
    task('account'),
    task('mixed'),
    task('resting', { working: false, awaitingUser: true }),
    task('flow', { mode: 'workflow' }),
  ]
  const map = new Map(tasks.map((x) => [x.id, x]))
  const stopped: [string, StopReason][] = []
  const closed: string[] = []
  const s = {
    live: new Map(tasks.map((x) => [x.id, { task: x, rev: 0 }])),
    store: {
      list: async () => [...map.values()],
      get: async (id: string) => map.get(id) ?? null,
      update: async (id: string, tk: TaskT) => void map.set(id, tk),
    },
    deps: { projects: { get: async () => ({ id: 'p' }) }, agents: { list: async () => [] } },
    stopTask: (id: string, reason: StopReason) => void stopped.push([id, reason]),
    closeWaiting: async (id: string) => void closed.push(id),
  } as unknown as TasksScope
  const { holdWake } = createBudget(s)
  runs('api', '', 'ds')
  runs('account', '', '')
  runs('mixed', '', '')
  runs('mixed', 'sub', 'ds')
  runs('resting', '', 'ds')
  runs('flow', 'node', 'ds')
  const sub = new AbortController()
  helperStops.set(helperKey('mixed', 'sub'), sub)

  const ds = ApiConfig.parse({ id: 'ds', name: 'DS', protocol: 'anthropic', models: ['m'] })
  await updateSettings((c) => ({ ...c, apis: [ds], spend: { ...c.spend, cap: 1, period: 'day' } }))
  await noteSpend(LedgerRow.parse({ api: 'ds', model: 'm', inputTokens: 1, cost: 2, currency: 'CNY', price: 'user' }))
  await new Promise((r) => setTimeout(r, 50))

  assert.deepEqual(stopped, [
    ['api', 'budget'],
    ['flow', 'budget'],
  ])
  assert.deepEqual(closed, ['resting'])
  assert.ok(sub.signal.aborted)
  assert.deepEqual(
    [...map.values()].map((x) => x.messages.length),
    [1, 0, 0, 0, 1],
    '停下的对话里写一行为什么，别的不写',
  )
  // 子对话的结果、后台命令要把对话叫起来时：下一轮走供应商的不叫，用账号的照叫
  const idle = (id: string, model: string) => task(id, { status: 'done', working: false, model })
  assert.equal(await holdWake(idle('idle-api', 'ds::m')), 'over')
  assert.equal(await holdWake(idle('idle-account', '')), undefined)
})
