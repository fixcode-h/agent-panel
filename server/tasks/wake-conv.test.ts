/**
 * 叫醒对话的唯一入口（server/tasks/wake-conv.ts）：闸门装在里面，谁来叫都过；没叫起来的内容留得住；日志说得清。
 * 运行：npm run test:unit
 */
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import type { PeerKind, StopReason, Task as TaskT, TaskMessage } from '../../shared/schema.ts'
import type { WakeBy } from '../../shared/wake.ts'
import type { TasksScope } from './scope.ts'
import type { Live } from './types.ts'

const tmp = mkdtempSync(path.join(tmpdir(), 'agent-panel-wake-'))
process.env.AGENT_PANEL_DATA = tmp
const { Task } = await import('../../shared/schema.ts')
const { setLang } = await import('../../shared/i18n.ts')
const { WAKE_BY } = await import('../../shared/wake.ts')
const { dropHeld, hasHeld, holdForNextTurn, noteHeldBy } = await import('../exec/delivery.ts')
const { createBudget } = await import('./budget.ts')
const { createChildMessages } = await import('./child-messages.ts')
const { createStuckChild } = await import('./stuck-child.ts')
const { setTaskLogPath } = await import('./log.ts')
const { wakeTask } = await import('./merge/wake.ts')
const { followHeld, stashHeld, wakeConv } = await import('./wake-conv.ts')

setLang('zh')
setTaskLogPath((id) => path.join(tmp, `${id}.log`))
const at = '2026-12-23T00:00:00.000Z'
let n = 0
/** over：这组对话已经到了用量上限；上限停下的对话多半记成 done、没有停下原因，只能现算 */
const conv = (status: TaskT['status'], stopReason?: StopReason, over = false, extra = {}) =>
  Task.parse({
    id: `w${++n}`,
    projectId: 'p',
    title: `对话 ${n}`,
    mode: 'chat',
    status,
    stopReason,
    createdAt: at,
    updatedAt: at,
    usage: { inputTokens: over ? 5000 : 0, outputTokens: 0 },
    ...extra,
  })

/** started：真开了新一轮的对话 id；steered：交进正在跑的那一轮的正文 */
function rig(...tasks: TaskT[]) {
  const map = new Map(tasks.map((x) => [x.id, x]))
  const started: string[] = []
  const steered: string[] = []
  const alerts: string[] = []
  const s = {
    live: new Map<string, Live>(),
    completing: new Map(),
    store: {
      list: async () => [...map.values()],
      get: async (id: string) => map.get(id) ?? null,
      update: async (id: string, tk: TaskT) => void map.set(id, tk),
    },
    deps: { projects: { get: async () => ({ id: 'p', budget: { tokens: 1000, costUsd: 0 } }) } },
    planKids: async () => [],
    peerOf: async (from: TaskT, rel: string, kind: string) => ({ id: from.id, title: from.title, name: '', rel, kind }),
    runningConv: (id: string) => s.live.get(id),
    followUp: async (id: string) => {
      started.push(id)
      return map.get(id)!
    },
    deliver: async (e: Live, m: TaskMessage) => {
      steered.push(m.text)
      return { task: e.task, how: 'steer' }
    },
    alertOn: (_id: string, _kind: string, text: string) => () => void alerts.push(text),
  } as unknown as TasksScope
  s.holdWake = createBudget(s).holdWake
  s.wakeConv = (id, text, meta) => wakeConv(s, id, text, meta)
  Object.assign(s, createChildMessages(s))
  return { s, map, started, steered, alerts }
}
const live = (task: TaskT, over: Partial<Live> = {}) =>
  ({ task, stop: false, rev: 0, abort: new AbortController(), ...over }) as Live
const line = (text: string, over: Partial<TaskMessage> = {}): TaskMessage => ({
  id: `m${++n}`,
  role: 'system',
  agentId: '',
  step: '',
  text,
  tools: [],
  panel: 'background',
  at,
  ...over,
})
const logOf = (id: string) => readFileSync(path.join(tmp, `${id}.log`), 'utf8')
const tick = () => new Promise((r) => setTimeout(r, 10))

const STOPS: [string, () => TaskT, string][] = [
  ['空闲', () => conv('done'), ''],
  ['用户停下', () => conv('stopped', 'user'), 'user'],
  ['用量上限停下', () => conv('stopped', 'budget'), 'budget'],
  ['核对收成已中断', () => conv('stopped', 'lost'), 'lost'],
  ['到了用量上限但记成完成（V1-4）', () => conv('done', undefined, true), 'over'],
]
for (const by of Object.keys(WAKE_BY) as WakeBy[])
  test(`「${by}」来叫：停着的不叫起来，内容留在对话和收件箱里，日志写清谁叫的、为什么没叫`, async () => {
    for (const [name, make, why] of STOPS) {
      const tk = make()
      const r = rig(tk)
      // 用户亲手的操作不拦；父对话交代的只看超没超限
      const hold = by === 'user' ? '' : by === 'parent' && why !== 'over' ? '' : why
      const how = await r.s.wakeConv(tk.id, '结果来了', { by, panel: 'note' })
      assert.equal(how, hold ? 'hold' : 'next', name)
      assert.deepEqual(r.started, hold ? [] : [tk.id], name)
      const now = r.map.get(tk.id)!
      assert.equal(now.messages.length, hold ? 1 : 0, name)
      assert.deepEqual(
        now.inbox.map((x) => [x.title, x.text, x.held, x.mid]),
        hold ? [[WAKE_BY[by], '结果来了', true, now.messages[0].id]] : [],
        name,
      )
      const log = logOf(tk.id)
      assert.match(log, new RegExp(`\\[叫醒\\] by=${by} .*how=${hold ? `hold hold=${hold} kept=true` : 'next'}`), name)
    }
  })

test('调用方自己有去处的（drop）：挡下时不重复留一份', async () => {
  const tk = conv('stopped', 'user')
  const r = rig(tk)
  assert.equal(await r.s.wakeConv(tk.id, '接着做', { by: 'nudge', panel: 'nudge', drop: true }), 'hold')
  assert.deepEqual([tk.messages.length, tk.inbox.length], [0, 0])
})

test('用户停下的对话只是点开看一眼、CLI 预热着：照样不叫；用户真发过话就算在执行', async () => {
  const tk = conv('stopped', 'user')
  const r = rig(tk)
  const entry = live({ ...tk, status: 'running', prewarming: true } as TaskT, { prewarmFrom: 'stopped' })
  r.s.live.set(tk.id, entry)
  assert.equal(await r.s.wakeConv(tk.id, '结果', { by: 'background', panel: 'background' }), 'hold')
  assert.equal(entry.task.inbox.length, 1, '留在预热着的那一份上，用户发话时交给它')
  entry.prewarmFrom = undefined
  assert.equal(await r.s.wakeConv(tk.id, '结果二', { by: 'background', panel: 'background' }), 'steer')
})

test('用户停的是整棵树：随父对话停下的子对话不被结果叫起来；父对话接着跑了就照常叫', async () => {
  const parent = conv('stopped', 'user')
  const kid = conv('stopped', 'parent', false, { parentTaskId: parent.id })
  const r = rig(parent, kid)
  assert.equal(await r.s.wakeConv(kid.id, '等的对话到了', { by: 'watch', panel: 'watch' }), 'hold')
  parent.status = 'done'
  assert.equal(await r.s.wakeConv(kid.id, '等的对话到了', { by: 'watch', panel: 'watch' }), 'next')
})

test('交给子对话：结果类的替它留着、算交到了；催它的算没交到、不留；用户替它答的、父对话交代的照常叫', async () => {
  const cases: [
    TaskMessage['panel'],
    PeerKind | undefined,
    StopReason,
    { ok: boolean; woke: boolean; kept: boolean },
  ][] = [
    ['background', undefined, 'user', { ok: true, woke: false, kept: true }],
    ['build', 'build', 'user', { ok: true, woke: false, kept: true }],
    ['build', 'test', 'user', { ok: true, woke: false, kept: true }],
    ['nudge', undefined, 'user', { ok: false, woke: false, kept: false }],
    ['build', undefined, 'user', { ok: false, woke: false, kept: false }],
    [undefined, 'answer', 'user', { ok: true, woke: true, kept: false }],
    [undefined, 'task', 'user', { ok: true, woke: true, kept: false }],
    ['build', 'merge', 'user', { ok: true, woke: true, kept: false }],
    // 整组对话到了用量上限：父对话交代的说清交不出去，合并没成的退回信留着
    [undefined, 'task', 'budget', { ok: false, woke: false, kept: false }],
    ['build', 'merge', 'budget', { ok: true, woke: false, kept: true }],
    [undefined, 'answer', 'budget', { ok: true, woke: true, kept: false }],
  ]
  for (const [panel, kind, stop, want] of cases) {
    const parent = conv('done')
    const kid = conv('stopped', stop, stop === 'budget', { parentTaskId: parent.id })
    const r = rig(parent, kid)
    const got = await r.s.sendToChild(parent.id, kid.id, '正文', panel, kind)
    assert.deepEqual(
      { ok: got.ok, woke: r.started.length > 0, kept: r.map.get(kid.id)!.inbox.length > 0 },
      want,
      `${panel}/${kind}/${stop}：${got.info}`,
    )
  }
})

test('收尾请求、别的父对话传话：对方停着就进它的收件箱、说没有马上交到，不报警；用户点的「交给父对话决定」照常叫', async () => {
  const to = conv('stopped', 'user')
  const from = conv('done')
  const r = rig(to, from)
  const peer = await r.s.peerOf(from, 'peer', 'chat', '')
  assert.equal(await wakeTask(r.s, to.id, from, '传句话', { peer }), false)
  assert.equal(r.started.length, 0)
  assert.deepEqual([r.map.get(to.id)!.inbox.length, r.map.get(to.id)!.messages.length], [1, 1])
  assert.deepEqual(r.alerts, [])
  assert.equal(await wakeTask(r.s, to.id, from, '请你决定', { panel: 'workflow', by: 'user' }), true)
  assert.deepEqual(r.started, [to.id])
})

test('到上限停下的那一刻后台结果正排着队：转进收件箱，不接着开；用户自己排的照常接着做', async () => {
  const tk = conv('done', undefined, true)
  const r = rig(tk)
  const bg = line('慢测试跑完了')
  tk.messages.push(bg)
  holdForNextTurn(tk.id, bg)
  noteHeldBy(tk.id, bg.id, 'background')
  await followHeld(r.s, tk.id)
  assert.deepEqual(r.started, [])
  assert.equal(hasHeld(tk.id), false)
  assert.deepEqual(
    tk.inbox.map((x) => [x.title, x.text]),
    [['后台命令', '慢测试跑完了']],
  )
  assert.equal(tk.messages.length, 1)
  // 前面是面板排的、后面是用户排的：面板的留进收件箱，用户那条开新的一轮
  const more = line('又一条结果')
  const own = line('再改一处', { role: 'user', panel: undefined })
  tk.messages.push(more, own)
  holdForNextTurn(tk.id, more)
  holdForNextTurn(tk.id, own)
  await followHeld(r.s, tk.id)
  assert.deepEqual(r.started, [tk.id])
  assert.equal(tk.inbox.length, 2)
  dropHeld(tk.id)
})

test('收尾的时候被用户停下：不当成故障报，内容只留一份；排着的结果一样转进收件箱', async () => {
  const tk = conv('done')
  const r = rig(tk)
  let end = () => {}
  const entry = live(tk, { done: new Promise<void>((x) => (end = x)) })
  r.s.live.set(tk.id, entry)
  const woke = r.s.wakeConv(tk.id, '结果', { by: 'background', panel: 'background' })
  await tick()
  assert.equal(hasHeld(tk.id), true)
  Object.assign(tk, { status: 'stopped', stopReason: 'user' })
  r.s.live.delete(tk.id)
  const lost = dropHeld(tk.id)
  await stashHeld(r.s, tk, lost)
  end()
  assert.equal(await woke, 'held')
  assert.deepEqual([tk.messages.length, tk.inbox.length, r.started.length], [1, 1, 0])
})

test('卡住的子对话停掉以后整组已经到了用量上限：不重启、不换人接手，照常上报父对话', async () => {
  const parent = conv('done', undefined, true)
  const kid = conv('stopped', 'stalled', false, { parentTaskId: parent.id })
  const r = rig(parent, kid)
  const told: string[] = []
  const spawned: string[] = []
  Object.assign(r.s, {
    stopTask: (id: string) => r.s.live.delete(id),
    reportToParent: async (tk: TaskT) => void told.push(tk.id),
    spawnChildOf: async (id: string) => (spawned.push(id), { ok: false, info: '' }),
  })
  const entry = live(kid)
  r.s.live.set(kid.id, entry)
  const stuck = createStuckChild(r.s)
  await stuck.restartStuck(entry, 10)
  assert.deepEqual([r.started, spawned, told], [[], [], [kid.id]])
  assert.equal(stuck.recovering(kid.id), false)
})
