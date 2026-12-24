// 对话用哪个 CLI、模型和思考强度。单独成文件：shared/task.ts 有行数上限
import { isProviderRef } from '../providers/ref.ts'

/**
 * 对话里能不能选 CLI、模型和思考强度：对话都能（用角色的对话在新建时和对话中都能换，空值 = 跟随角色），
 * 工作流节点跟着节点的角色走，不在这里选
 */
export const canPickRun = (mode: string) => mode !== 'workflow'

/**
 * 对话实际用的 CLI、模型和思考强度。对话自己选的（task.cli / model / effort，空值 = 不指定）优先：
 * - CLI：对话选过就用它；没选过时角色指定了 CLI 用角色的，跟随默认 CLI 的角色（和不用角色的对话）用会话所在的 CLI
 *   （第一次运行时记下的 sessionCli）。否则用户改了默认 CLI，已有对话的下一条消息会悄悄换成另一个 CLI、开新会话（实测报告问题 7）。
 *   会话所在的不是谁选的，带上 `autoCli`：模型写了供应商、或者启用了全局三档时，它跑不了那家就换（shared/providers/route.ts）。
 * - 模型、强度：对话选过就用它；没选过时用角色的，但对话换到了角色以外的 CLI 时角色的模型是另一家的，回到新 CLI 的默认。
 *   跟随默认 CLI 的角色（cli 为空）本来就会被套到任意 CLI 上，模型多半是档位，由 agentRun 按 CLI 换算，照样用角色的。
 * - 对话只选了「哪家的哪个模型」、没点名 CLI：角色固定的 CLI 不再算数，由模型决定用谁跑。
 * 用角色的对话里换 Agent / 模型 / 强度只改这个对话，角色本身不动（用户 2026-12-11：角色只在开始时选，其余随时能换）。
 * 工作流节点不走这里（只看节点选的档位，见 nodeAgentRun）。
 */
export function withTaskModel<A extends { id: string; cli: string; model: string; effort: string }>(
  agent: A,
  task: { mode: string; agentId: string; cli?: string; model?: string; effort?: string; sessionCli?: string },
): A & { autoCli?: boolean } {
  if (task.mode === 'workflow' || task.agentId !== agent.id) return agent
  const chosen = task.cli || (isProviderRef(task.model) ? '' : agent.cli)
  const cli = chosen || task.sessionCli || ''
  // 角色跟随默认 CLI 时角色的模型、强度对哪个 CLI 都算数；不用角色的对话（id 为空）没有自己的模型
  const same = agent.id && !agent.cli ? true : cli === agent.cli
  const model = task.model || (same ? agent.model : '')
  const effort = task.effort || (same ? agent.effort : '')
  // 什么都没改时原样返回同一个对象：调用方拿它当 memo 依赖
  if (cli === agent.cli && model === agent.model && effort === agent.effort) return agent
  return { ...agent, cli, model, effort, ...(cli && !chosen && { autoCli: true }) }
}

/**
 * 父对话在对话设置里给子对话定的 CLI / 模型 / 思考强度（Task.childRun，空值 = 不指定）盖到子对话的角色上。
 * 换了 CLI 时角色原来的模型、强度是另一个 CLI 的，没另外指定就用新 CLI 的默认；
 * 只定了「哪家的哪个模型」、没点名 CLI 的，角色固定的 CLI 不再算数，由模型决定用谁跑（和 withTaskModel 一个规矩）
 */
export function withChildRun<A extends { cli: string; model: string; effort: string }>(
  agent: A,
  run: { cli: string; model: string; effort: string } | undefined,
): A {
  if (!run || !(run.cli || run.model || run.effort)) return agent
  const cli = run.cli || (isProviderRef(run.model) ? '' : agent.cli)
  const same = cli === agent.cli
  return {
    ...agent,
    cli,
    model: run.model || (same ? agent.model : ''),
    effort: run.effort || (same ? agent.effort : ''),
  }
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
  // 选的是「哪家的哪个模型」时不点名 CLI：点了名，以后换到这个 CLI 跑不了的那家会报错，而不是自己换过去
  return { cli: isProviderRef(pick.model) ? '' : pick.cli, model: pick.model, effort: keep ? task.effort! : '' }
}
