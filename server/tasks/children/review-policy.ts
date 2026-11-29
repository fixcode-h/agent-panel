/**
 * 子对话收尾要不要评审（shared/parent-modes 的 childReview）：按父对话的角色定。
 * 协调器的子对话改了代码必须先评审；全能对话的子对话评审只在用户要时才做。
 * 收尾门禁（merge/submit.ts）、收尾提示（engine 的 buildPart）、没请验收时的提醒都按这一个口径，不各自判断
 */
import { childReviewRequired, parentModeOf } from '../../../shared/parent-modes/index.ts'
import type { Task } from '../../../shared/schema.ts'
import type { TasksScope } from '../scope.ts'
import { metaTask } from '../read.ts'

export async function childReviewOn(sc: TasksScope, child: Pick<Task, 'parentTaskId'>): Promise<boolean> {
  const id = child.parentTaskId
  if (!id) return true
  const parent = await metaTask(sc, id).catch(() => null)
  // 读不到父对话或角色列表时按要评审算：宁可多评审一次，也不悄悄放过门禁
  const agents = await sc.deps.agents.list().catch(() => null)
  if (!parent || !agents) return true
  return childReviewRequired(agents.find((a) => a.id === parent.agentId))
}

/**
 * 这个顶层对话一轮做完就停、面板不推「接着做」（shared/parent-modes 的 nudge 是 native，例如全能对话）：
 * 和直接用 CLI 一样，用户不发话就不再开新一轮；子对话等着收尾的提醒不在这里管
 */
export async function nativeTurns(sc: TasksScope, conv: Pick<Task, 'parentTaskId' | 'agentId'>): Promise<boolean> {
  if (conv.parentTaskId) return false
  const agents = await sc.deps.agents.list().catch(() => [])
  return parentModeOf(agents.find((a) => a.id === conv.agentId)).nudge === 'native'
}
