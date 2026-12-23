/**
 * 计划里的评审步骤跟着收尾门禁走（报告 B5，2026-12-23）：门禁按「上次评审之后改没改过」判断要不要再评，
 * 计划、「收尾被拦」的原因和页面上那一步的状态得是同一个说法：不能门禁说不用再评、页面还挂着一条没做的评审，
 * 也不能门禁说又改了要再看、页面上评审那一步却是完成。
 */
import type { PlanTask } from './index.ts'
import { activePlan, finishStepNow, FIX_PREFIX, isSettled, needsFix, setStatus } from './index.ts'

/** 上次评审还算数：进行中的计划里没做完的评审步骤标完成，备注写明为什么没有再派。返回有没有改动 */
export function settleReviewSteps(task: PlanTask, note: string, now = new Date().toISOString()): boolean {
  const open = (activePlan(task)?.steps ?? []).filter((s) => s.review && !isSettled(s.status))
  for (const s of open) finishStepNow(task, s.id, note, now)
  return open.length > 0
}

/**
 * 评审完又改了文件：最后一条评审步骤退回进行中，备注写清又改了什么（派了复看、拿回结论再标完成）。
 * 计划里已经有一条没做完的评审步骤（正在派复看、或自己新列了一条）时不动。返回有没有改动
 */
export function reopenReviewStep(task: PlanTask, why: string, now = new Date().toISOString()): boolean {
  const plan = activePlan(task)
  const steps = (plan?.steps ?? []).filter((s) => s.review)
  const last = steps.filter((s) => s.status === 'done').at(-1)
  if (!plan || !last || steps.some((s) => !isSettled(s.status))) return false
  setStatus(last, 'running', now)
  last.note = `${FIX_PREFIX}${why}`.slice(0, 300)
  plan.updatedAt = now
  return true
}

/**
 * 评审已经派出去了：评审步骤上「需要修复：又改了…要接着看」说的事已经在做，把这句清掉，状态不动（拿回结论后由 Agent 标完成）。
 * 不清的话复看通过了计划面板还标着要修，每轮提示也一直叫它「先查清原因、修好后重做」，它会再派一次。返回有没有改动
 */
export function reviewSent(task: PlanTask, now = new Date().toISOString()): boolean {
  const plan = activePlan(task)
  const asked = (plan?.steps ?? []).filter((s) => s.review && needsFix(s))
  if (!plan || !asked.length) return false
  for (const s of asked) {
    s.note = ''
    s.updatedAt = now
  }
  plan.updatedAt = now
  return true
}
