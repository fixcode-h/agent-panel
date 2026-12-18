// 对话用哪个 CLI、模型和思考强度。单独成文件：shared/task.ts 有行数上限
import { agentRun, defaultCli } from '../settings.ts'
import type { Settings } from '../schema.ts'

/**
 * 对话里能不能选 CLI、模型和思考强度：对话都能（用角色的对话在新建时和对话中都能换，空值 = 跟随角色），
 * 工作流节点跟着节点的角色走，不在这里选
 */
export const canPickRun = (mode: string) => mode !== 'workflow'

/**
 * 对话实际用的 CLI、模型和思考强度。对话自己选的（task.cli / model / effort，空值 = 不指定）优先：
 * - CLI：对话选过就用它；没选过时角色指定了 CLI 用角色的，跟随默认 CLI 的角色（和不用角色的对话）用会话所在的 CLI
 *   （第一次运行时记下的 sessionCli）。否则用户改了默认 CLI，已有对话的下一条消息会悄悄换成另一个 CLI、开新会话（实测报告问题 7）。
 * - 模型、强度：对话选过就用它；没选过时用角色的，但对话换到了角色以外的 CLI 时角色的模型是另一家的，回到新 CLI 的默认。
 *   跟随默认 CLI 的角色（cli 为空）本来就会被套到任意 CLI 上，模型多半是档位，由 agentRun 按 CLI 换算，照样用角色的。
 * 用角色的对话里换 Agent / 模型 / 强度只改这个对话，角色本身不动（用户 2026-12-11：角色只在开始时选，其余随时能换）。
 * 工作流节点不走这里（固定用默认 CLI 的档位，见 nodeAgentRun）。
 */
export function withTaskModel<A extends { id: string; cli: string; model: string; effort: string }>(
  agent: A,
  task: { mode: string; agentId: string; cli?: string; model?: string; effort?: string; sessionCli?: string },
): A {
  if (task.mode === 'workflow' || task.agentId !== agent.id) return agent
  const cli = task.cli || agent.cli || task.sessionCli || ''
  // 角色跟随默认 CLI 时角色的模型、强度对哪个 CLI 都算数；不用角色的对话（id 为空）没有自己的模型
  const same = agent.id && !agent.cli ? true : cli === agent.cli
  const model = task.model || (same ? agent.model : '')
  const effort = task.effort || (same ? agent.effort : '')
  // 什么都没改时原样返回同一个对象：调用方拿它当 memo 依赖
  if (cli === agent.cli && model === agent.model && effort === agent.effort) return agent
  return { ...agent, cli, model, effort }
}

/**
 * 对话下一轮实际会用的 CLI（界面上「环境」那一行、能不能插话都按它）：用角色的按 withTaskModel + agentRun，
 * 不用角色的对话按对话自己选的、会话所在的、默认 CLI 依次取；工作流没有单一的 CLI，返回空
 */
export function chatCliOf(
  task: { mode: string; agentId: string; cli?: string; model?: string; effort?: string; sessionCli?: string },
  agent: { id: string; cli: string; model: string; effort: string } | undefined,
  settings: Settings,
) {
  if (agent) return agentRun(withTaskModel(agent, task), settings).cli
  if (task.mode === 'workflow') return ''
  return task.cli || task.sessionCli || defaultCli(settings)
}

/** 「换个模型重试」能选的模型：这个 CLI 现在能用的模型里去掉正在用的那个，顺序照模型列表 */
export function retryModelChoices<M extends { id: string }>(models: M[], current: string): M[] {
  return models.filter((m) => m.id && m.id !== current)
}

/**
 * 「换个模型重试」选了模型后，对话上要改哪些字段：用不用角色都一样，记成这个对话自己选的 CLI 和模型（角色本身不动）。
 * 原来的思考强度新模型不支持时清掉（回到默认），不然 CLI 会因为强度不认直接报错
 */
export function retryModelPatch(
  task: { effort?: string },
  pick: { cli: string; model: string; efforts?: string[] },
): { cli: string; model: string; effort: string } {
  const keep = !!task.effort && (!pick.efforts || pick.efforts.includes(task.effort))
  return { cli: pick.cli, model: pick.model, effort: keep ? task.effort! : '' }
}
