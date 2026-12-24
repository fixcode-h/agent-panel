/**
 * 「现在在等什么」的总表：等待种类 × 判断点，每一格写死。改了 shared/tasks/awaiting.ts 的规则，这张表要一起改，
 * 改的时候就看得到是哪一格变了（以前五处各写一份，互相矛盾也没人发现）。运行：npm run test:unit
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import type { Task } from '../schema.ts'
import {
  AWAIT_KINDS,
  AWAIT_POINTS,
  awaitFacts,
  awaiting,
  IGNORED,
  type AwaitKind,
  type AwaitPoint,
} from './awaiting.ts'

/** 等 = 在等，这时停下是对的，不推；推 = 不算在等，照样推 */
const TABLE: Record<AwaitKind, Record<AwaitPoint, '等' | '推'>> = {
  asking: { plan: '等', 'no-plan': '等', 'wrap-up': '等', merge: '等', steer: '等' },
  input: { plan: '等', 'no-plan': '等', 'wrap-up': '等', merge: '等', steer: '等' },
  // 父对话自己有后台编译时也不催它收尾：结果回来会开新的一轮，到时再提醒（用户 2026-11-04 报）
  background: { plan: '等', 'no-plan': '等', 'wrap-up': '等', merge: '等', steer: '等' },
  helpers: { plan: '等', 'no-plan': '等', 'wrap-up': '等', merge: '等', steer: '等' },
  workflow: { plan: '等', 'no-plan': '等', 'wrap-up': '等', merge: '等', steer: '等' },
  wrap: { plan: '等', 'no-plan': '等', 'wrap-up': '等', merge: '等', steer: '等' },
  // 别的子对话还在跑，不妨碍先收已经请了收尾的；用户插的话正是要转给在跑的子对话的
  children: { plan: '等', 'no-plan': '等', 'wrap-up': '推', merge: '等', steer: '推' },
  // 等的可能正是请了收尾的那个子对话：当成在等，两边互相等住
  conv: { plan: '等', 'no-plan': '等', 'wrap-up': '推', merge: '等', steer: '等' },
}

for (const kind of AWAIT_KINDS)
  test(`在等「${kind}」：每个判断点按总表`, () => {
    for (const point of AWAIT_POINTS)
      assert.equal(awaiting({ [kind]: true }, point), TABLE[kind][point] === '等' ? kind : '', `${kind} × ${point}`)
  })

test('什么都没在等：每个判断点都是空；不算在等的格子都写了原因', () => {
  for (const point of AWAIT_POINTS) assert.equal(awaiting({}, point), '')
  for (const row of Object.values(IGNORED)) for (const why of Object.values(row)) assert.ok(why.length > 10)
})

test('同时在等两样、其中一样在这个判断点不算：取算数的那一样', () => {
  assert.equal(awaiting({ children: true, background: true }, 'wrap-up'), 'background')
  assert.equal(awaiting({ children: true, conv: true }, 'wrap-up'), '')
})

const at = '2026-12-01T00:00:00.000Z'
const mk = (over: Record<string, unknown> = {}) =>
  ({ status: 'running', requests: [], steps: [], runs: [], ...over }) as unknown as Task
const idle = { input: false, background: 0, children: 0 }
const on = (tk: Task, x = idle) =>
  Object.entries(awaitFacts(tk, x))
    .filter(([, v]) => v)
    .map(([k]) => k)

test('从任务和服务端的事实算每种等待', () => {
  assert.deepEqual(on(mk()), [])
  assert.deepEqual(on(mk({ requests: [{ id: 'r' }] })), ['asking'])
  // 用户喊停了一次运行，计划停在「先问用户」
  const hold = { kind: 'user', ref: 'ask-first', state: 'waiting' }
  assert.deepEqual(on(mk({ plans: [{ id: 'p', steps: [{ id: '1', children: [], waits: [hold] }] }] })), ['asking'])
  assert.deepEqual(on(mk({ child: { parentAsks: [{ id: 'q' }] } })), ['asking'])
  assert.deepEqual(on(mk({ steps: [{ id: 'h', slot: 'sub', status: 'running' }] })), ['helpers'])
  assert.deepEqual(on(mk({ runs: [{ status: 'running' }] })), ['workflow'])
  assert.deepEqual(on(mk(), { input: true, background: 0, children: 0 }), ['input'])
  assert.deepEqual(on(mk(), { input: false, background: 1, children: 2 }), ['background', 'children'])
  // 请过收尾：待处理、合并中、父对话在测的都在等；没合进去、没测过的退回自己修，不算在等
  for (const state of ['requested', 'merging', 'testing'])
    assert.deepEqual(on(mk({ child: { wrapRequest: { state, at } } })), ['wrap'], state)
  for (const state of ['failed', 'test-failed'])
    assert.deepEqual(on(mk({ child: { wrapRequest: { state, at } } })), [], state)
  // 登记了「等别的对话」，没绑计划步骤也算
  const wait = (state: string) => ({ watch: { waits: [{ id: 'w', then: 'wake', state, targets: [], createdAt: at }] } })
  assert.deepEqual(on(mk(wait('waiting'))), ['conv'])
  assert.deepEqual(on(mk(wait('met'))), [])
})
