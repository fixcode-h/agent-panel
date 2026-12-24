/**
 * 「安装到 Agent」和「整理 Agent 目录」的接口契约（ADR 0100）：服务端 server/skills/agent-install.ts、
 * server/skills/agent-cleanup.ts，网页也按这里的形状
 */
import { z } from 'zod'
import type { PortabilityInfo } from './portability.ts'

/** 能装的 Agent */
export interface AgentTarget {
  id: string
  name: string
  color: string
  /** 安装目录的写法（未展开 ~），界面上显示 */
  dir: string
  /** 展开后的完整路径（/ 分隔） */
  path: string
  /** 同一个目录还会被哪些 Agent 读到（CLI id） */
  readers: string[]
}

/**
 * 一个技能在某个 Agent 里的状态：missing 没装；same 是最新版；old 面板装的、没改过、但不是这一版；
 * changed 面板装的、后来被改过；foreign 目录里有同名技能，但不是面板装的；
 * mounted 这个 Agent 已经挂载了面板并且挂着这个技能（ADR 0113），再装一份会重复，不给装
 */
export type AgentInstallState = 'missing' | 'same' | 'old' | 'changed' | 'foreign' | 'mounted'

export interface AgentSkillRow {
  agent: string
  /** 装到（或会装到）的完整目录 */
  path: string
  state: AgentInstallState
  /** 账上有（面板装进去的）：只有这些能更新、卸载；目录里自己有一份、内容正好一样的不算 */
  recorded: boolean
  /** 装进去以后这个 Agent 在设置里停用了（或者删掉了）：不在能装的清单里，装过的照样列出来、能卸载 */
  off?: boolean
}

export interface AgentSkillInfo {
  targets: AgentTarget[]
  rows: AgentSkillRow[]
  portability: PortabilityInfo
}

export const AgentInstallBody = z.object({
  skill: z.string().min(1).max(100),
  agent: z.string().min(1).max(40),
})
export type AgentInstallBody = z.infer<typeof AgentInstallBody>

/** 整理 Agent 目录：扫出来的一份 */
export interface AgentDirFinding {
  skill: string
  /** 完整目录（/ 分隔），也是执行时的 id */
  path: string
  /** clean 面板放的、没改过；changed 面板放的、改过；mine 用户自己装到 Agent 的（转成记账） */
  group: 'clean' | 'changed' | 'mine'
  /** 会读到它的 Agent */
  readers: string[]
  /** 装在 mine 组：哪个 Agent 的目录 */
  agent?: string
  level: PortabilityInfo['level']
}

export const AgentCleanupBody = z.object({
  /** 要移走（挪进回收站）的目录 */
  remove: z.array(z.string()).max(500).default([]),
})
export type AgentCleanupBody = z.infer<typeof AgentCleanupBody>
