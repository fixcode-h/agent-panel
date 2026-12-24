import type { Project } from '../../../shared/schema.ts'
import type { McpTool } from '../../plugins/sdk.ts'
import type { ExtSession } from '../sessions.ts'

/**
 * 对外的工具从哪来（接口 + 注册表，ADR 0114）：插件工具、插件动作、面板自己的工具各是一个来源，登记在 ../catalog.ts。
 * 清单和调用都只认这里的条目，加一种只加一个来源
 */
export interface ExtTool {
  /** 对外的名字，不超过 shared/external/ids.ts 的 TOOL_NAME_MAX */
  name: string
  /** 挂载页的条目 id（tool:<插件>.<组>）；undefined 是 panel_job 这种跟着列的 */
  item?: string
  /** 权限行全名（ue.exec）；按这次的参数算 */
  perms: (args: Record<string, unknown>) => readonly string[]
  /** 不看参数、固定归的那一行：它是「不许」时整个不列 */
  fixedPerm?: string
  /** 参数表里有 project。现在能不能用不看它，看 blocked：UE 有自己的项目表，没认出面板项目时也可能能用 */
  needsProject: boolean
  /** 弹窗和日志里「要做什么」那一句 */
  what: (args: Record<string, unknown>) => string
  /** 同一个项目里同一个键的一次只跑一个 */
  exclusive?: string
  /** 一定很快、不会回编号：列出来的全是这种时不带 panel_job */
  quick?: boolean
  tool: McpTool
  /** 归谁：插件 id，面板自己的是 panel。确认里写的权限行（PluginConfirm.perm）不带前缀，拼全名用它 */
  pluginId?: string
}

export interface ExtSourceCtx {
  session: ExtSession
  project?: Project
  /** 工具的 project 参数原文 */
  want?: string
}

export interface ExtSourceAsk extends ExtSourceCtx {
  /** 调用时只要这一个：别的插件不用问，问一遍最多要等 8 秒 */
  only?: string
  /** 这个 Agent 勾着的条目：一组都没勾的插件不去问，它的用法说明也不带 */
  checked: ReadonlySet<string>
}

export interface ExtSourceResult {
  tools: ExtTool[]
  /** 工具名 → 现在为什么用不了：照样列，调用时把原因当错误回 */
  blocked?: Record<string, string>
  /** 交给 Agent 的用法说明 */
  hint?: string
}

export interface ExtSource {
  id: string
  /** 能列的工具；要项目又没有的，用 blocked 说原因或不返回 */
  tools: (c: ExtSourceAsk) => Promise<ExtSourceResult>
}
