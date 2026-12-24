import type { GuardId } from './guards.ts'

/**
 * 能挂到面板外 Agent 的一项（ADR 0113）：约定、一个技能、一组工具、一个钩子、用户自己的一个 MCP 服务。
 * 来源是注册表（server/mounts/items/）：自带技能、插件、用户自己的各一个，加来源只加一个
 */
export type MountKind = 'rules' | 'skill' | 'tool' | 'mcp' | 'hook'

/**
 * 用不了的原因（灰掉，页面按它给一句话）：
 * later 插件已经能对外，但这一组工具还没放开；plugin-old 插件版本太旧或没跑起来，拿不到它的入口；
 * needs-tools 正文里要用面板的工具，离开面板没有；needs-group 要用的那组工具用不了
 */
export type ItemBlocked = 'later' | 'plugin-old' | 'needs-tools' | 'needs-group'

export interface MountItem {
  /** 固定不变，勾选按它存：rules、skill:<名字>、tool:<插件>.<组>、mcp:<名字>、hook:<名字> */
  id: string
  kind: MountKind
  category: string
  /** 页面上的名字：技能名、工具组名、MCP 条目名（服务端已按界面语言取好） */
  name: string
  /** 一句话（同上） */
  desc: string
  source: 'builtin' | 'plugin' | 'mine'
  /** 插件的显示名 */
  from?: string
  recommend: boolean
  unlessNative?: string
  /** 要一起勾的工具组的条目 id */
  requires: string[]
  /** 工具组里有哪些工具 */
  tools?: string[]
  /** 要开着面板才有用 */
  needsPanel?: boolean
  blocked?: ItemBlocked
  /** 技能的 SKILL.md（/ 分隔），点名字能打开看 */
  path?: string
}

export const RULES_ID = 'rules'
export const skillItemId = (name: string) => `skill:${name}`
export const toolItemId = (plugin: string, group: string) => `tool:${plugin}.${group}`
/** 从工具组的条目 id 取插件 id；不是工具组的为 undefined */
export const pluginOfItem = (id: string) => /^tool:([^.]+)\./.exec(id)?.[1]
export const myMcpItemId = (name: string) => `mcp:${name}`
/** 自动保护（./guards.ts） */
export const guardItemId = (id: GuardId) => `hook:${id}`
/** 从条目 id 取技能名；不是技能的为 undefined */
export const skillOfItem = (id: string) => (id.startsWith('skill:') ? id.slice(6) : undefined)
