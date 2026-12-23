/** 认评审子任务：是不是评审角色派出来的、最近一次评审是哪一步。门禁、状态、阶段说明都从这里认，不各写一份 */
import type { Agent, TaskStep } from '../schema.ts'
import { coreDefinition } from '../builtin/core.ts'

type AgentLite = Pick<Agent, 'id' | 'name' | 'origin'>

/** 子任务是按 id 或名字找角色的：用户自己建了同名的「评审」时，派出去的可能是那个，所以名字也认 */
export function reviewerCheck(agents: AgentLite[]): (agentId: string) => boolean {
  const name = coreDefinition('reviewer').agent.name
  const ids = new Set(agents.filter((a) => a.origin === 'builtin:reviewer' || a.name === name).map((a) => a.id))
  return (id) => ids.has(id)
}

/** 派出去的评审子任务，按派的先后 */
export const reviewSteps = <T extends Pick<TaskStep, 'slot' | 'agentId'>>(
  steps: T[],
  isReviewer: (agentId: string) => boolean,
): T[] => steps.filter((s) => s.slot === 'sub' && !!s.agentId && isReviewer(s.agentId))
