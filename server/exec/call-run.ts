/**
 * 一次调用由哪个角色跑、走谁家的哪个模型：开跑前的准备（run-setup.ts）和排并发名额（api-gate.ts）都从这里取。
 * 两处各算各的话，会占着 A 家的名额去请求 B 家
 */
import type { AgentCall } from '../../shared/engine/host.ts'
import { nodeAgentRun } from '../../shared/agents/role.ts'
import { turnRole } from '../../shared/conv-mode.ts'
import { agentRunWith, convRun } from '../../shared/providers/redirect.ts'
import { aliasAgent, type CliStatus } from '../../shared/schema.ts'
import { roleArgs, type AgentRun, type cliSettings } from '../../shared/settings.ts'
import { withTaskModel } from '../../shared/tasks/run.ts'
import { resolveCommand } from '../cli/source.ts'
import { childEnv } from './process.ts'
import type { RealContext } from './real-context.ts'

type Cs = ReturnType<typeof cliSettings>

export function callRun(
  ctx: Pick<RealContext, 'agents' | 'task' | 'settings'>,
  call: Pick<AgentCall, 'agentId' | 'tier'>,
) {
  const { task, settings } = ctx
  // agentId 为空表示这个对话不用 Agent 角色：不注入角色设定
  // 旧快照里记着已经合并删掉的角色时，按登记的转到合并目标（转成空就是不用角色）；Chat 页选的角色被删了按内置助手跑（turnRole）
  const id = ctx.agents.some((a) => a.id === call.agentId) ? call.agentId : aliasAgent(call.agentId)
  const found = turnRole(task, ctx.agents, id)
  if (!found) return undefined
  // 工作流里的调用只看节点选的档位；对话可以用角色自己的 CLI 和模型，也能临时换
  const agent = call.tier !== undefined ? nodeAgentRun(found, call.tier) : withTaskModel(found, task)
  // 两种都带上这个对话里的临时改道
  const run: AgentRun & { swapped?: string } =
    call.tier !== undefined ? agentRunWith(agent, settings, task.quotaResume?.swaps) : convRun(found, task, settings)
  // 额外参数是写给某个 CLI 的：都按角色自己的配置比（不算对话里选的、节点选的档），这一轮换了 CLI 就不带
  const extraArgs = roleArgs(found, run.cli, settings)
  return { id, found, agent: { ...agent, extraArgs }, run }
}

/**
 * 这一轮的 CLI 能不能用。停用的一律拦；没装的只拦走供应商的：CLI 是按协议配给它的，不是用户自己选的，
 * 启动后才报「找不到命令」他不知道该怎么办。检测结果有缓存，刚装好的再按命令找一次，不误报
 */
export function cliState(run: AgentRun, cs: Cs, clis: CliStatus[] | undefined): 'off' | 'missing' | '' {
  if (!cs.enabled) return 'off'
  const seen = run.api ? clis?.find((c) => c.id === run.cli) : undefined
  if (!seen || seen.installed) return ''
  return resolveCommand(cs.command, childEnv(cs.env)) ? '' : 'missing'
}
