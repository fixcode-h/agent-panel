/**
 * 对话之间的等待的服务（server/tasks/conv-watch.ts）：登记、对方到了叫醒、工具里等到直接交回、等不到、用户按钮、重启恢复。
 * 只用一个最小的假 scope，断言任务记录的改写和叫醒的话。
 * 运行：npx tsx --test server/tasks/conv-watch.test.ts
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import { Hono } from 'hono'
import type { Task as TaskT } from '../../shared/schema.ts'
import type { TasksScope } from './scope.ts'

const { Task } = await import('../../shared/schema.ts')
const { createConvWatch } = await import('./conv-watch.ts')
const { activeWait } = await import('../../shared/conv-watch/index.ts')
const { noteUnaccepted } = await import('./children/unaccepted.ts')
const { createPendingRegistry } = await import('../pending/registry.ts')
const { createPendingWaits } = await import('../pending/waits.ts')

const at = '2026-12-06T00:00:00.000Z'
const task = (over: Record<string, unknown>) =>
  Task.parse({ projectId: 'p', mode: 'chat', status: 'running', createdAt: at, updatedAt: at, ...over })
const plan = {
  id: 'pl',
  title: '计划',
  createdAt: at,
  updatedAt: at,
  steps: [{ id: 's1', title: '改调用方', status: 'running', note: '', waits: [], children: [] }],
}

function rig(tasks: TaskT[], inlineSec = 0) {
  const map = new Map(tasks.map((x) => [x.id, x]))
  const woke: { id: string; text: string }[] = []
  let ready!: () => void
  const s = {
    live: new Map(),
    pending: createPendingRegistry(),
    inlineJobs: createPendingWaits(),
    shuttingDown: false,
    ready: new Promise<void>((r) => (ready = r)),
    store: {
      get: async (id: string) => map.get(id) ?? null,
      list: async () => [...map.values()],
      childrenOf: async (id: string) => [...map.values()].filter((x) => x.parentTaskId === id),
      update: async (id: string, tk: TaskT) => void map.set(id, tk),
      edit: async (id: string, change: (t: TaskT) => unknown) => change(map.get(id)!),
    },
    taskDir: () => new Promise((r) => setTimeout(() => r(''), 50)),
    liveOf: async (t: TaskT) => ({
      state: t.status === 'running' ? 'running' : t.status === 'failed' ? 'failed' : 'done',
    }),
    lastReply: (t: TaskT) => (t.id === 'A' ? '接口已经改名为 fooV2' : ''),
    wakeConv: async (id: string, text: string) => {
      woke.push({ id, text })
      return 'new-turn'
    },
    alertOn: () => () => undefined,
    bad: (c: { json: (b: unknown, code: number) => Response }, msg: string, code = 400) => c.json({ error: msg }, code),
  } as unknown as TasksScope
  const w = createConvWatch(s, {
    settings: async () => ({ inlineSec, failGraceMin: 10, timeoutMin: 0, maxPerConv: 1 }),
  })
  const app = new Hono().route('/', w.routes())
  return { w, map, woke, ready: () => ready(), app, s }
}

const P = () => task({ id: 'P', title: '父对话' })
const A = (over: Record<string, unknown> = {}) => task({ id: 'A', parentTaskId: 'P', title: '接口改名', ...over })
const B = (over: Record<string, unknown> = {}) =>
  task({ id: 'B', parentTaskId: 'P', title: '调用方', plans: [plan], ...over })
const input = { targets: ['接口改名'], until: ['merged'], planStep: 's1', reason: '要用新接口' }

test('登记后挂起计划那一步；对方合回后叫醒它、那一步退回进行中、带上对方最后说的', async () => {
  const x = rig([P(), A(), B()])
  const r = await x.w.register('B', input)
  assert.ok(r.ok, r.info)
  assert.match(r.info, /已登记/)
  const b = x.map.get('B')!
  assert.equal(activeWait(b)?.targets[0].id, 'A')
  assert.equal(b.plans[0].steps[0].status, 'waiting')
  x.map.set('A', A({ mergedAt: '2026-12-06T01:00:00.000Z', status: 'done' }))
  await x.w.evaluate('B')
  assert.equal(x.woke.length, 1)
  assert.match(x.woke[0].text, /已经到了.*改调用方.*fooV2/s)
  const after = x.map.get('B')!
  assert.equal(activeWait(after), undefined)
  assert.equal(after.watch?.waits[0].state, 'met')
  assert.equal(after.plans[0].steps[0].status, 'running')
  // 再判一次不会叫醒第二次
  await x.w.evaluate('B')
  assert.equal(x.woke.length, 1)
  x.w.stop()
})

test('收下过的又改了、刚说完还在数改了几个文件：数完再判，不凭上一次收下叫醒', async () => {
  const x = rig([P(), A({ mergedAt: at, working: true }), B()])
  await x.w.register('B', input)
  const edit = { name: 'Edit', kind: 'edit', label: 'b.ts' }
  const said = { id: 'm1', role: 'agent', text: '又改了一处', at: '2026-12-06T01:00:00.000Z', tools: [edit] }
  x.map.set('A', A({ mergedAt: at, status: 'done', messages: [said] }))
  const counting = noteUnaccepted(x.s, 'A')
  await x.w.evaluate('B')
  assert.equal(x.woke.length, 0)
  assert.ok(activeWait(x.map.get('B')!))
  await counting
  assert.equal(x.map.get('A')!.child?.unaccepted, 1)
  x.w.stop()
})

test('工具里还在等时到了：结果直接当工具返回，不另外叫醒', async () => {
  const x = rig([P(), A(), B()], 5)
  const pending = x.w.register('B', { ...input, planStep: '' })
  await new Promise((r) => setTimeout(r, 50))
  x.map.set('A', A({ mergedAt: '2026-12-06T01:00:00.000Z' }))
  await x.w.evaluate('B')
  const r = await pending
  assert.match(r.info, /已经到了/)
  assert.equal(x.woke.length, 0)
  x.w.stop()
  // 登记完没等到、之后停在 wait_results 里：登记表里列得出这条等待，到了当工具结果交回，同样不另外叫醒
  const y = rig([P(), A(), B()])
  await y.w.register('B', { ...input, planStep: '' })
  const open = await y.s.pending.open('B')
  assert.equal(open[0]?.kind, 'conv')
  const waiting = y.s.inlineJobs.wait([open[0].id], 5000, { taskId: 'B' })
  y.map.set('A', A({ mergedAt: '2026-12-06T01:00:00.000Z' }))
  await y.w.evaluate('B')
  assert.match((await waiting).done[0].text, /已经到了/)
  assert.equal(y.woke.length, 0)
  y.w.stop()
})

test('登记时已经到了：不挂，直接说到了', async () => {
  const x = rig([P(), A({ mergedAt: at }), B()])
  const r = await x.w.register('B', input)
  assert.match(r.info, /已经到了/)
  assert.equal(activeWait(x.map.get('B')!), undefined)
  x.w.stop()
})

test('对方被删：叫醒说等不到', async () => {
  const x = rig([P(), A(), B()])
  await x.w.register('B', input)
  x.map.set('A', A({ deletedAt: at }))
  await x.w.evaluate('B')
  assert.match(x.woke[0].text, /等不到了.*删除/s)
  x.w.stop()
})

test('等待条按钮：已经好了继续 → 叫醒；取消 → 不叫醒；结束了再点报 409', async () => {
  const x = rig([P(), A(), B()])
  await x.w.register('B', input)
  const wid = activeWait(x.map.get('B')!)!.id
  const post = (how: string) =>
    x.app.request(`/B/watch/${wid}`, {
      method: 'POST',
      body: JSON.stringify({ do: how }),
      headers: { 'content-type': 'application/json' },
    })
  assert.equal((await post('force')).status, 200)
  assert.match(x.woke[0].text, /以用户说的为准/)
  assert.equal((await post('skip')).status, 409)
  await x.w.register('B', input)
  const wid2 = activeWait(x.map.get('B')!)!.id
  const r = await x.app.request(`/B/watch/${wid2}`, {
    method: 'POST',
    body: JSON.stringify({ do: 'cancel' }),
    headers: { 'content-type': 'application/json' },
  })
  assert.equal(r.status, 200)
  assert.equal(x.woke.length, 1)
  assert.equal(x.map.get('B')!.plans[0].steps[0].status, 'running')
  x.w.stop()
})

test('Agent 自己撤、对话被停止时撤：都不叫醒', async () => {
  const x = rig([P(), A(), B()])
  await x.w.register('B', input)
  assert.match((await x.w.cancelOwn('B')).info, /已撤掉/)
  await x.w.register('B', input)
  await x.w.cancelStopped('B')
  assert.equal(activeWait(x.map.get('B')!), undefined)
  assert.equal(x.woke.length, 0)
  x.w.stop()
})

test('用户在等待中发消息：等待不撤，前面带一句提醒', async () => {
  const x = rig([P(), A(), B()])
  await x.w.register('B', input)
  assert.match(x.w.userNote(x.map.get('B')!), /不会撤掉等待/)
  assert.equal(x.w.userNote(x.map.get('A')!), '')
  x.w.stop()
})

test('面板重启：盘上还在等的挂回去，期间已经到了的马上叫醒', async () => {
  const waiting = {
    id: 'w-old',
    targets: [{ id: 'A', title: '接口改名' }],
    until: ['merged'],
    since: at,
    then: 'wake',
  }
  const x = rig([P(), A({ mergedAt: '2026-12-06T02:00:00.000Z' }), B({ watch: { waits: [waiting] } })])
  x.ready()
  await new Promise((r) => setTimeout(r, 50))
  assert.equal(x.woke.length, 1)
  assert.equal(x.map.get('B')!.watch?.waits[0].state, 'met')
  x.w.stop()
})
