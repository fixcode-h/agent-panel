import type { AgentUsage, Task } from '@shared/schema'

type Usages = Pick<Task, 'messages' | 'usage'>

/**
 * 对话现在是谁在答话、它的上下文用量：最后一条回复的那个角色。会话栏的「上下文」和输入框下的圆环都用这里，两处不会对不上。
 * 不用角色的对话，用量记在空串名下：要按「有没有这条用量」判断，按角色 id 真假判断会当成还没回复过
 */
export function convUsage(task: Usages): { agentId: string; usage: AgentUsage } | null {
  const { agents } = task.usage
  // 只看对话自己的回复：派出的子任务（带 step）的回复也在 messages 里，算上的话会话栏在对话和子任务之间来回跳
  const last = [...task.messages].reverse().find((m) => m.role === 'agent' && !m.step && agents[m.agentId])
  const agentId = last?.agentId ?? Object.keys(agents).at(-1)
  return agentId !== undefined && agents[agentId] ? { agentId, usage: agents[agentId] } : null
}

/** 会话栏看的那一份：对话按 convUsage，工作流按最近开始的、报过窗口的节点 */
export function sessionUsage(task: Task): { agentId: string; usage: AgentUsage } | null {
  if (task.mode !== 'workflow') return convUsage(task)
  const { agents } = task.usage
  const at = [...task.steps]
    .filter((s) => s.usage?.window && agents[s.agentId])
    .sort((a, b) => b.startedAt.localeCompare(a.startedAt))[0]
  const agentId = at?.agentId ?? Object.keys(agents).at(-1)
  return agentId !== undefined && agents[agentId] ? { agentId, usage: agents[agentId] } : null
}
