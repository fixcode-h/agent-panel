/**
 * Codex app-server 新版条目的换算，从 codex.ts 的适配器里拆出来（函数长度基线）：
 * agentMessage 的 phase、自带多 Agent 的 collabAgentToolCall、MCP 调用的 mcpToolCall。
 */
import { t } from '../../../shared/i18n.ts'
import { pluginCallIn } from '../../../shared/plugins/deferred-tools.ts'
import type { ToolUse } from '../../../shared/schema.ts'
import { clipDetail, toolText, type CliEvent } from '../parsers.ts'

/** agentMessage 的 phase：commentary 是过程中的说明，partial_answer / final_answer 是给用户的答复；旧版本没有这个字段 */
export const phaseOf = (item: any): 'commentary' | 'final' | undefined =>
  item?.phase === 'commentary'
    ? 'commentary'
    : item?.phase === 'final_answer' || item?.phase === 'partial_answer'
      ? 'final'
      : undefined

/**
 * Codex 自带的多 Agent（设置里默认关掉，见 codex.json 的 noBuiltinAgents）：用户打开了的话至少看得见它派了谁、做了什么，
 * 以前落到 default 整条丢掉，对话里只看到它停着不动
 */
export function collabAgentEvents(item: any): CliEvent[] {
  return [
    {
      type: 'tool',
      tool: {
        kind: 'other',
        name: t('Codex 子 Agent'),
        label: String(item.tool ?? ''),
        detail: item.model ? String(item.model) : '',
        input: item.prompt ? clipDetail(String(item.prompt)) : undefined,
        failed: item.status === 'failed' || undefined,
      },
    },
  ]
}

/** 没流式输出过的整段回复：性质（phase）跟着这段一起报，item/started 没带 phase 时也补上 */
export function wholeMessageEvents(item: any): CliEvent[] {
  if (!item.text) return []
  const phase = phaseOf(item)
  return [...(phase ? [{ type: 'phase' as const, phase }] : []), { type: 'text', text: item.text }]
}

/** MCP 工具调用（mcpToolCall 条目，完成时整条带结果）画成一行 */
export function mcpRow(item: any): ToolUse {
  // 工具自己回的出错（isError）：Codex 只把 status 记成 failed，原因在 result 里、没有 error。只看 error 会当成功显示
  const failed = !!item.error || item.status === 'failed'
  const out = item.error ? (item.error.message ?? item.error) : item.result && (item.result.content ?? item.result)
  // 经 more_tools 调的插件工具换成插件工具本身，和直接调一样显示（parsers.ts 的 toolEvent 同一个规矩）
  const x = pluginCallIn(`mcp__${item.server}__${item.tool}`, item.arguments)
  const args = x ? x.args : item.arguments
  return {
    kind: 'other',
    name: 'MCP',
    label: `${x?.server ?? item.server ?? 'mcp'} · ${x?.tool ?? item.tool ?? ''}`,
    detail: failed ? t('失败') : '',
    input: args ? clipDetail(JSON.stringify(args, null, 2)) : undefined,
    output: out ? clipDetail(toolText(out)) : undefined,
    failed: failed || undefined,
  }
}
