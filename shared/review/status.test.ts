import { test } from 'node:test'
import assert from 'node:assert/strict'
import { childReviewStatus } from './status.ts'
import type { Task } from '../schema.ts'

const agents = [{ id: 'rev', name: '评审', origin: 'builtin:reviewer' }]
type T = Parameters<typeof childReviewStatus>[0]
const task = (over: Partial<T> = {}): T =>
  ({ parentTaskId: 'p', plans: [], steps: [], changes: [], worktree: null, ...over }) as unknown as T
const plan = (status: string) =>
  [{ id: 'pl', steps: [{ id: 's1', title: '评审本次改动', status, review: true }] }] as unknown as Task['plans']
const reviewStep = (status: string, verdict?: string) =>
  [
    { slot: 'sub', agentId: 'rev', status, title: '评审', ...(verdict ? { submitted: { verdict } } : {}) },
  ] as unknown as Task['steps']

test('顶层对话没有评审进度', () => {
  assert.equal(childReviewStatus(task({ parentTaskId: undefined }), agents, true), undefined)
})

test('没改文件、或评审只在用户要时才做：不用等评审', () => {
  assert.equal(childReviewStatus(task(), agents, true), 'none')
  assert.equal(childReviewStatus(task({ changes: [{}] as unknown as Task['changes'] }), agents, false), 'none')
})

test('改了代码：评审步骤没完成、评审没交结论都算没修完，标完成且交了结论才算修完', () => {
  const changes = [{}] as unknown as Task['changes']
  assert.equal(childReviewStatus(task({ changes }), agents, true), 'pending')
  assert.equal(
    childReviewStatus(task({ changes, plans: plan('waiting'), steps: reviewStep('done', 'fail') }), agents, true),
    'pending',
  )
  assert.equal(
    childReviewStatus(task({ changes, plans: plan('done'), steps: reviewStep('running') }), agents, true),
    'pending',
  )
  assert.equal(
    childReviewStatus(task({ changes, plans: plan('done'), steps: reviewStep('done', 'fail') }), agents, true),
    'settled',
  )
  // 评审只在用户要时才做的子对话，用户要了、计划里列了评审：一样等它做完
  assert.equal(childReviewStatus(task({ changes, plans: plan('running') }), agents, false), 'pending')
})

test('评审做完以后换了新计划：之后没再改文件就不用再等评审，又改了要等', () => {
  const at = (n: number) => `2026-12-23T00:0${n}:00.000Z`
  const steps = [
    { slot: 'sub', agentId: 'rev', status: 'done', submitted: { verdict: 'pass' }, startedAt: at(1), endedAt: at(2) },
  ]
  const next = (list: unknown[]) => [{ id: 'p2', createdAt: at(3), steps: list }]
  const base = { changes: [{}], steps } as unknown as Partial<T>
  const open = [{ id: 's1', title: '评审本次改动', status: 'pending', review: true }]
  for (const list of [open, []])
    assert.equal(
      childReviewStatus(task({ ...base, plans: next(list) as unknown as Task['plans'] }), agents, true),
      'settled',
    )
  const messages = [{ role: 'agent', at: at(4), tools: [{ kind: 'edit' }] }] as unknown as Task['messages']
  assert.equal(
    childReviewStatus(task({ ...base, plans: next(open) as unknown as Task['plans'], messages }), agents, true),
    'pending',
  )
})
