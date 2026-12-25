import type { Agent, Task, TaskMessage, ToolUse } from '../schema.ts'
import { panelToolIn } from '../panel-tools.ts'
import { needsFix } from '../plan/index.ts'
import { editedSince } from './edited-since.ts'
import { reviewerCheck } from './reviewer.ts'
import { codeReviews, lastReviewed, reviewDone } from './since.ts'

/**
 * 子对话的评审走到哪了（用户 2026-12-05：子对话改完代码不要马上问要不要跑测试，评审完、评审的意见修完、代码没问题了再问）。
 * 交给插件钩子（HookInput.review）：UE 插件按它决定 GameTest 什么时候能问用户。
 * - none：这一轮不用等评审（没改文件，或父对话是全能这类评审只在用户要时才做的、计划里也没列评审）
 * - pending：改了代码，评审还没做完，或评审的意见还没处理完（计划里评审那一步还没标完成）
 * - settled：计划里的评审步骤都标了完成（拿回结论、逐条处理完才标），最近一次评审子任务跑完并用 submit_verdict 交了结论；
 *   或者评审做完以后换了一份新计划、之后没再改过文件（没改过就不用重评，报告 B5）
 * 和收尾门禁（shared/review/gate.ts）读同一份事实：计划的 review 步骤 + 评审子任务的结论；处置（review_triage）要到 submit_merge 才交，这里不看。
 * 评审之后又改了什么要跑 git 才知道，也留给门禁查：查出来会把计划里的评审步骤退回进行中，这里就跟着是 pending
 */
export type ReviewStatus = 'none' | 'pending' | 'settled'

/**
 * 派评审的那条消息里，派完之后又改了文件：几次工具调用中间没说话就都在一条消息里，消息只记开头的时间，
 * 只按时间看（editedSince）会把评审之后改的当成之前改的
 */
function editedAfterSpawn(messages: Pick<TaskMessage, 'role' | 'at' | 'tools'>[], startedAt: string): boolean {
  const spawns = (x: ToolUse) => panelToolIn(`${x.name ?? ''} ${x.label}`) === 'spawn_agents'
  const from = messages.filter((m) => m.role === 'agent' && m.at <= startedAt && m.tools.some(spawns))
  const tools = from.at(-1)?.tools ?? []
  return tools.slice(tools.findIndex(spawns) + 1).some((x) => x.kind === 'edit' && !x.failed)
}

export function childReviewStatus(
  task: Pick<Task, 'parentTaskId' | 'plans' | 'steps' | 'changes' | 'worktree'> &
    Partial<Pick<Task, 'messages' | 'child'>>,
  agents: Pick<Agent, 'id' | 'name' | 'origin'>[],
  required: boolean,
): ReviewStatus | undefined {
  if (!task.parentTaskId) return undefined
  const isReviewer = reviewerCheck(agents)
  const last = codeReviews(task.steps, isReviewer).at(-1)
  // 取最后一份计划，不管它是不是已经整份做完：评审步骤标完成后计划可能刚好全部做完
  const plan = task.plans?.at(-1)
  const planned = (plan?.steps ?? []).filter((s) => s.review)
  const seen = lastReviewed(task.steps, isReviewer)
  const messages = task.messages ?? []
  if (
    plan &&
    seen &&
    seen === last &&
    plan.createdAt > seen.endedAt &&
    // 收尾门禁查出又改了、把这一步退回来的（用命令改的文件只有它认得出）
    !planned.some(needsFix) &&
    !editedSince({ messages, child: task.child }, seen.startedAt) &&
    !editedAfterSpawn(messages, seen.startedAt)
  )
    return 'settled'
  if (planned.length) {
    if (planned.some((s) => s.status !== 'done')) return 'pending'
    return last && reviewDone(last) ? 'settled' : 'pending'
  }
  const edited = task.changes.length > 0 || !!task.worktree
  return edited && required ? 'pending' : 'none'
}
