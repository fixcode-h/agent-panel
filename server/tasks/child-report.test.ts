/**
 * 子对话状态上报（children/report.ts）的时机：一轮说完后要查 git、读盘才报，
 * 这期间排着的消息可能已经被取走、新的一轮正在启动，不能还拿旧的那份报「已完成」。
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import { newTask } from '../../shared/task.ts'
import type { Task } from '../../shared/schema.ts'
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

/** 查合没合回这一步是异步的：meanwhile 就是这一步期间发生的事 */
function rig(meanwhile: (live: Map<string, object>) => void) {
  const told: string[] = []
  const live = new Map<string, object>()
  const task = kid()
  const sc = {
    shuttingDown: false,
    childRecovering: () => false,
    releaseAfter: async () => {},
    merging: new Set(),
    background: { list: () => [] },
    startQueue: new Set(),
    live,
    store: { get: async (id: string) => (id === 'kid' ? task : null), update: async () => {} },
    childUnmerged: async () => (meanwhile(live), false),
    stuckAfterNudge: () => false,
    mergeNudged: new Set(),
    peerOf: async () => undefined,
    noteParent: async (...a: unknown[]) => void told.push((a[5] as { state: string }).state),
  }
  const counts = { scan: { at: Date.now(), counts: () => ({ childrenNeeds: 0 }) } }
  const ctx = { sc, mergeStalls: new Map(), reportedState: new Map(), counts } as unknown as ChildrenCtx
  return { run: () => reportChild(ctx, 'kid'), told }
}

test('子对话状态上报：报的时候新的一轮已经开工，就等它结束再报；真停下了照常报完成', async () => {
  const idle = rig(() => {})
  await idle.run()
  assert.deepEqual(idle.told, ['done'])

  // 占住了执行位、还在启动：working 还没标上
  const starting = rig((live) => live.set('kid', { task: kid() }))
  await starting.run()
  assert.deepEqual(starting.told, [])

  // 已经跑起来了：内存里是新的那一份，手里拿着的还是旧的
  const again = rig((live) => live.set('kid', { task: { ...kid(), working: true }, done: Promise.resolve() }))
  await again.run()
  assert.deepEqual(again.told, [])
})
