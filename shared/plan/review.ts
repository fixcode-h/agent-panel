/**
 * 计划里的评审步骤跟着收尾门禁走（报告 B5，2026-12-23）：门禁按「上次评审之后改没改过」判断要不要再评，
 * 计划、「收尾被拦」的原因和页面上那一步的状态得是同一个说法：不能门禁说不用再评、页面还挂着一条没做的评审，
 * 也不能门禁说又改了要再看、页面上评审那一步却是完成。
 */
import type { PlanStep } from '../schema.ts'
import type { PlanTask } from './index.ts'
import { activePlan, finishStepNow, FIX_PREFIX, isSettled, needsFix, setStatus } from './index.ts'

/** 上次评审还算数：进行中的计划里没做完的评审步骤标完成，备注写明为什么没有再派。返回有没有改动 */
export function settleReviewSteps(task: PlanTask, note: string, now = new Date().toISOString()): boolean {
  const open = (activePlan(task)?.steps ?? []).filter((s) => s.review && !isSettled(s.status))
  for (const s of open) finishStepNow(task, s.id, note, now)
  return open.length > 0
}

/** 进行中、什么说明都没有的评审步骤：复看派出去时清过说明（reviewSent），没看成就停在这个样子 */
const bare = (s: PlanStep) => !!s.review && s.status === 'running' && !s.note

/**
 * 评审完又改了文件：最后一条评审步骤退回进行中，备注写清又改了什么（派了复看、拿回结论再标完成）。
 * 已经停在进行中、没有说明的（复看派出去清掉了说明，面板重启等原因没看成）把说明写回来。
 * 计划里有别的没做完的评审步骤（在等结果、或自己新列了一条）时不动；正在复看时由调用方不调这里。返回有没有改动
 */
export function reopenReviewStep(task: PlanTask, why: string, now = new Date().toISOString()): boolean {
  const plan = activePlan(task)
  const steps = (plan?.steps ?? []).filter((s) => s.review)
  const open = steps.filter((s) => !isSettled(s.status))
  const last = open.length ? open.filter(bare).at(-1) : steps.filter((s) => s.status === 'done').at(-1)
  if (!plan || !last) return false
  setStatus(last, 'running', now)
  last.note = `${FIX_PREFIX}${why}`.slice(0, 300)
  plan.updatedAt = now
  return true
}

/**
 * 评审已经派出去了：评审步骤上「需要修复：又改了…要接着看」说的事已经在做，把这句清掉，状态不动（拿回结论后由 Agent 标完成）。
 * 不清的话复看通过了计划面板还标着要修，每轮提示也一直叫它「先查清原因、修好后重做」，它会再派一次。返回清掉的说明，没看成时由 reviewLost 写回去
 */
export function reviewSent(task: PlanTask, now = new Date().toISOString()): ReviewMark[] {
  const plan = activePlan(task)
  const asked = (plan?.steps ?? []).filter((s) => s.review && needsFix(s))
  if (!plan) return []
  const marks = asked.map((s) => ({ planId: plan.id, id: s.id, note: s.note }))
  for (const s of asked) {
    s.note = ''
    s.updatedAt = now
  }
  if (marks.length) plan.updatedAt = now
  return marks
}

/** 派复看时清掉的一条说明：哪份计划的哪一步、原文 */
export interface ReviewMark {
  planId: string
  id: string
  note: string
}

/**
 * 派出去的评审没看成（失败、被停掉、没交结论）：把清掉的说明写回去，不然计划里只剩一条没有说明的「进行中」，
 * 又改了什么、要接着看哪部分就丢了。这期间换了计划、Agent 自己改过那一步的不动。返回有没有改动
 */
export function reviewLost(task: PlanTask, marks: ReviewMark[], now = new Date().toISOString()): boolean {
  const plan = activePlan(task)
  const back = marks.flatMap((m) => {
    const step = plan?.id === m.planId ? plan.steps.find((s) => s.id === m.id && bare(s)) : undefined
    return step ? [{ step, note: m.note }] : []
  })
  if (!plan || !back.length) return false
  for (const { step, note } of back) {
    step.note = note
    step.updatedAt = now
  }
  plan.updatedAt = now
  return true
}
