/**
 * 计划里的评审步骤跟着收尾门禁走（报告 B5，2026-12-23）：门禁按「上次评审之后改没改过」判断要不要再评，
 * 计划、「收尾被拦」的原因和页面上那一步的状态得是同一个说法：不能门禁说不用再评、页面还挂着一条没做的评审，
 * 也不能门禁说又改了要再看、页面上评审那一步却是完成。
 */
import type { PlanTask } from './index.ts'
import { activePlan, finishStepNow, FIX_PREFIX, isSettled, setStatus } from './index.ts'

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
