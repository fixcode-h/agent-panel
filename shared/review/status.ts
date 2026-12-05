import type { Agent, Task } from '../schema.ts'
import { coreDefinition } from '../builtin/core.ts'
import { verdictOf } from '../submitted.ts'

/**
 * 子对话的评审走到哪了（用户 2026-12-05：子对话改完代码不要马上问要不要跑测试，评审完、评审的意见修完、代码没问题了再问）。
 * 交给插件钩子（HookInput.review）：UE 插件按它决定 GameTest 什么时候能问用户。
 * - none：这一轮不用等评审（没改文件，或父对话是全能这类评审只在用户要时才做的、计划里也没列评审）
 * - pending：改了代码，评审还没做完，或评审的意见还没处理完（计划里评审那一步还没标完成）
 * - settled：计划里的评审步骤都标了完成（拿回结论、逐条处理完才标），最近一次评审子任务跑完并用 submit_verdict 交了结论
 * 和收尾门禁（shared/review/gate.ts）读同一份事实：计划的 review 步骤 + 评审子任务的结论；处置（review_triage）要到 submit_merge 才交，这里不看
 */
export type ReviewStatus = 'none' | 'pending' | 'settled'

export function childReviewStatus(
  task: Pick<Task, 'parentTaskId' | 'plans' | 'steps' | 'changes' | 'worktree'>,
  agents: Pick<Agent, 'id' | 'name' | 'origin'>[],
  required: boolean,
): ReviewStatus | undefined {
  if (!task.parentTaskId) return undefined
  const reviewerName = coreDefinition('reviewer').agent.name
  const isReviewer = (id: string) =>
    agents.some((a) => a.id === id && (a.origin === 'builtin:reviewer' || a.name === reviewerName))
  // 取最后一份计划，不管它是不是已经整份做完：评审步骤标完成后计划可能刚好全部做完
  const planned = (task.plans?.at(-1)?.steps ?? []).filter((s) => s.review)
  if (planned.length) {
    if (planned.some((s) => s.status !== 'done')) return 'pending'
    const last = task.steps.filter((s) => s.slot === 'sub' && !!s.agentId && isReviewer(s.agentId)).at(-1)
    return last && last.status === 'done' && verdictOf(last) ? 'settled' : 'pending'
  }
  const edited = task.changes.length > 0 || !!task.worktree
  return edited && required ? 'pending' : 'none'
}
