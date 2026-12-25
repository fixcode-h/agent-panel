/**
 * 插件工具请用户确认（McpCallContext.confirm，插件接口 2 / 17）：走面板自己的「允许 / 拒绝」请求卡片，和推送授权同一种。
 * 插件给了 rule 时卡片上多一个「这个对话里一直允许」：选了记成对话的放行规则 `plugin:<插件 id>:<键>`（插件 id 由
 * server/plugins/mcp.ts 加上；和 CLI 审批卡的「一直允许」同一处 task.grants），之后同一个键直接允许、不再出卡，在「放行规则」里查得到。
 * 从 plugin-run.ts 拆出：那边只管挂工具
 */
import type { PluginConfirm, PluginConfirmResult } from '../plugins/sdk.ts'
import type { RequestCtx } from './panel-requests.ts'
import { grantGate } from '../grants/gate.ts'

/** 插件确认的放行规则：和 CLI 的 command: / file: / tool: 分开，`<插件 id>:<插件定的键>` 原样接在后面 */
export const pluginRule = (key: string) => (key.trim() ? `plugin:${key.trim()}` : '')

export async function pluginConfirm(
  ctx: RequestCtx,
  run: { step: string; agentId: string },
  req: PluginConfirm,
  own: Set<string>,
  /** 这次工具调用的取消信号：CLI 等不及掐断了调用，卡片跟着作废，不留一张点了也没人收的卡 */
  call?: AbortSignal,
): Promise<PluginConfirmResult> {
  // 工作流自带的、这个对话放行过的直接过并留一行；否则弹卡（server/grants/gate.ts）。
  // 插件工具请确认时这次 MCP 调用一定还没结束：放行小标挂到最近一张还在执行的工具卡片上
  const r = await grantGate(
    call ? { ...ctx, signal: AbortSignal.any([ctx.signal, call]) } : ctx,
    {
      rule: req.rule ? pluginRule(req.rule) : '',
      label: req.ruleLabel?.trim() || '',
      title: req.title,
      detail: req.detail ?? '',
      diff: req.diff,
      step: run.step,
      agentId: run.agentId,
      match: { kinds: ['other'], running: true },
    },
    own,
  )
  // 停止对话时请求作废：按拒绝处理，插件那边不会写入
  return { allow: r.allow, ...(r.allow && r.always ? { always: true } : {}), message: r.message }
}
