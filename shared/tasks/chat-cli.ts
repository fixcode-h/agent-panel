// 对话下一轮用哪个 CLI。不放进 run.ts：run.ts 会被契约探查用纯 node 加载，
// 引了 settings.ts 就连带加载 CLI 定义的 json，纯 node 认不出（e2e contracts 分片，c4de9ba 踩过）
import { convRun } from '../providers/redirect.ts'
import type { Settings } from '../schema.ts'

/**
 * 对话下一轮实际会用的 CLI（界面上「环境」那一行、能不能插话都按它），和服务端启动时同一个算法（convRun）。
 * 不用角色的对话按对话自己选的、会话所在的、全局三档或默认 CLI 依次取；工作流没有单一的 CLI，返回空
 */
export function chatCliOf(
  task: Parameters<typeof convRun>[1],
  agent: { id: string; cli: string; model: string; effort: string } | undefined,
  settings: Settings,
) {
  if (!agent && task.mode === 'workflow') return ''
  if (agent) return convRun(agent, task, settings).cli
  // 角色被删了、还没读到的也按「不用角色」算
  return convRun({ id: '', cli: '', model: '', effort: '' }, { ...task, agentId: '' }, settings).cli
}
