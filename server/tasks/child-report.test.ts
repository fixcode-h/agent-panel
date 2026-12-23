/**
 * 子对话状态上报（children/report.ts）的时机：一轮说完后要查 git、读盘才报，
 * 这期间排着的消息可能已经被取走、新的一轮正在启动，不能还拿旧的那份报「已完成」。
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import { newTask } from '../../shared/task.ts'
import type { Task } from '../../shared/schema.ts'
import { Diagnosis } from '../../shared/bug/diagnosis-schema.ts'
import { reportChild } from './children/report.ts'
import type { ChildrenCtx } from './children/context.ts'

const kid = (): Task => ({
  createdAt: '2026-12-23T00:00:00.000Z',
  updatedAt: '2026-12-23T00:00:00.000Z',
  ...newTask({ projectId: 'p1', mode: 'chat', prompt: '改一下' } as never, undefined, '', 'kid'),
  id: 'kid',
  parentTaskId: 'dad',
  status: 'done',
})

type Scene = { live: Map<string, object>; task: Task; completing: Map<string, Promise<void>> }

/** 查合没合回这一步是异步的：meanwhile 就是这一步期间发生的事，返回 true 是查出来「没合回」 */
function rig(meanwhile: (s: Scene) => boolean | void) {
  const told: string[] = []
  const sent: { text: string; settle?: { ok: boolean } }[] = []
  const live = new Map<string, object>()
  const task = kid()
  const completing = new Map<string, Promise<void>>()
  const sc = {
    shuttingDown: false,
    childRecovering: () => false,
    releaseAfter: async () => {},
    merging: new Set(),
    background: { list: () => [] },
    startQueue: new Set(),
    live,
    store: { get: async (id: string) => (id === 'kid' ? task : null), update: async () => {} },
    childUnmerged: async () => !!meanwhile({ live, task, completing }),
    stuckAfterNudge: () => false,
    mergeNudged: new Set(),
    peerOf: async () => undefined,
    noteParent: async (...a: unknown[]) => {
      told.push((a[5] as { state: string }).state)
      sent.push({ text: a[2] as string, settle: a[4] as { ok: boolean } | undefined })
    },
  }
  const counts = { scan: { at: Date.now(), counts: () => ({ childrenNeeds: 0 }) } }
  const ctx = { sc, mergeStalls: new Map(), reportedState: new Map(), completing, counts } as unknown as ChildrenCtx
  return { run: () => reportChild(ctx, 'kid'), told, sent, task }
}

test('子对话状态上报：报的时候新的一轮已经开工，就等它结束再报；真停下了照常报完成', async () => {
  const idle = rig(() => {})
  await idle.run()
  assert.deepEqual(idle.told, ['done'])

  // 占住了执行位、还在启动：working 还没标上
  const starting = rig(({ live }) => void live.set('kid', { task: kid() }))
  await starting.run()
  assert.deepEqual(starting.told, [])

  // 已经跑起来了：内存里是新的那一份，手里拿着的还是旧的
  const again = rig(({ live }) => void live.set('kid', { task: { ...kid(), working: true }, done: Promise.resolve() }))
  await again.run()
  assert.deepEqual(again.told, [])
})

test('子对话状态上报：查合没合回时父对话正好合完、收口了，不再说它「还没请你收尾」', async () => {
  const owed = rig(() => true)
  await owed.run()
  assert.deepEqual(owed.told, ['unfinished'], '真的停在合回前没请收尾：照常报')

  // 正在删独立分支的目录：git 读不出来，按「没合回」算
  const closing = rig(({ completing }) => (completing.set('kid', Promise.resolve()), true))
  await closing.run()
  assert.deepEqual(closing.told, [])

  // 查的时候还没合回，查完已经收口了
  const closed = rig(({ task }) => ((task.mergedAt = '2026-12-23T00:01:00.000Z'), (task.resolved = true)))
  await closed.run()
  assert.deepEqual(closed.told, [])
})

test('子对话状态上报：诊断流程走到一半停下，不能报「交付完了」、也不催它收尾；等它的那一步继续等', async () => {
  const at = '2026-12-23T00:00:00.000Z'
  const bug = (over: object) =>
    ({ kind: 'report', diagnoses: [Diagnosis.parse({ version: 1, at, confirmed: true, ...over })] }) as Task['bug']
  const report = async (b: Task['bug'], unmerged = false) => {
    const x = rig(() => unmerged)
    x.task.bug = b
    await x.run()
    return { state: x.told[0], ...x.sent[0] }
  }
  // 用户刚同意根因，它没交方案就停了；加过临时日志、分支上有改动的也一样
  for (const unmerged of [false, true]) {
    const r = await report(bug({ phase: 'cause', status: 'approved' }), unmerged)
    assert.equal(r.state, 'unfinished')
    assert.equal(r.settle, undefined, '父对话计划里等它的那一步不能标完成')
    assert.match(r.text, /诊断流程还没走完/)
    assert.match(r.text, /诊断报告只能由用户在报告上确认/)
    assert.doesNotMatch(r.text, /交付完了|submit_merge/)
  }
  // 走到头的照旧：验证用户点了结束；查下来不用改代码、用户同意了
  assert.equal((await report(bug({ phase: 'verify', status: 'approved' }))).state, 'done')
  const noFix = { kind: 'config', how: '把开关打开' }
  assert.equal((await report(bug({ phase: 'cause', status: 'approved', noFix }))).state, 'done')
  assert.equal((await report(bug({ phase: 'cause', status: 'cancelled' }))).state, 'done')
})
