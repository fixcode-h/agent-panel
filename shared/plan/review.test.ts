import assert from 'node:assert/strict'
import { test } from 'node:test'
import { applyPlan, needsFix, type PlanTask } from './index.ts'
import { reopenReviewStep, reviewLost, reviewSent } from './review.ts'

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
  assert.deepEqual(reviewSent(task), [], '没退回过的不动')
  assert.equal(reopenReviewStep(task, '评审之后又改了 a.ts'), true)
  assert.ok(needsFix(step()))
  assert.equal(reviewSent(task).length, 1)
  assert.deepEqual([step().status, step().note], ['running', ''])
  // Agent 自己写的备注不是面板写的「要修」，不能清
  step().note = '第一份通过，第二份还在看'
  assert.deepEqual(reviewSent(task), [])
  assert.equal(step().note, '第一份通过，第二份还在看')
})

test('复看没看成：清掉的说明写回那一步；这期间 Agent 自己改过、换了计划的不动', () => {
  const task = planned()
  const step = () => task.plans[0].steps[1]
  const why = '需要修复：评审之后又改了 a.ts'
  reopenReviewStep(task, '评审之后又改了 a.ts')
  const marks = reviewSent(task)
  assert.equal(reviewLost(task, marks), true)
  assert.deepEqual([step().status, step().note], ['running', why])
  assert.equal(reviewLost(task, marks), false, '已经写着了')

  reviewSent(task)
  step().note = '复看卡住了，先跑测试'
  assert.equal(reviewLost(task, marks), false)
  assert.equal(step().note, '复看卡住了，先跑测试')

  step().note = ''
  assert.equal(reviewLost(task, [{ ...marks[0], planId: '别的计划' }]), false)

  // 面板重启这类没机会写回来的：下一次收尾被拦时补上；自己新列的一条还没开始的不动
  assert.equal(reopenReviewStep(task, '评审之后又改了 a.ts'), true)
  assert.equal(step().note, why)
  step().status = 'pending'
  step().note = ''
  assert.equal(reopenReviewStep(task, '评审之后又改了 a.ts'), false)
})
