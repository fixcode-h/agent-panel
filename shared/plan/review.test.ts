import assert from 'node:assert/strict'
import { test } from 'node:test'
import { applyPlan, needsFix, type PlanTask } from './index.ts'
import { reopenReviewStep, reviewSent } from './review.ts'

const planned = (): PlanTask => {
  const task = { plans: [] } as unknown as PlanTask
  applyPlan(task, {
    steps: [
      { title: '改逻辑', status: 'done' },
      { title: '评审本次改动', status: 'done', review: true },
      { title: '跑完整测试', status: 'pending' },
    ],
  })
  return task
}

test('评审之后又改了：评审那一步退回来写明要修；复看派出去就不再标着要修，状态留给 Agent 拿回结论后改', () => {
  const task = planned()
  const step = () => task.plans[0].steps[1]
  assert.equal(reviewSent(task), false, '没退回过的不动')
  assert.equal(reopenReviewStep(task, '评审之后又改了 a.ts'), true)
  assert.ok(needsFix(step()))
  assert.equal(reviewSent(task), true)
  assert.deepEqual([step().status, step().note], ['running', ''])
  // Agent 自己写的备注不是面板写的「要修」，不能清
  step().note = '第一份通过，第二份还在看'
  assert.equal(reviewSent(task), false)
  assert.equal(step().note, '第一份通过，第二份还在看')
})
