// 对话下一轮用哪个 CLI。不放进 run.ts：run.ts 会被契约探查用纯 node 加载，
// 引了 settings.ts 就连带加载 CLI 定义的 json，纯 node 认不出（e2e contracts 分片，c4de9ba 踩过）
import { agentRun, defaultCli } from '../settings.ts'
import type { Settings } from '../schema.ts'
import { withTaskModel } from './run.ts'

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
