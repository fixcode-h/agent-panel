/**
 * 「安装到 Agent」和「整理 Agent 目录」的接口契约（ADR 0100）：服务端 server/skills/agent-install.ts、
 * server/skills/agent-cleanup.ts，演示后端和网页都按这里的形状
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
 * changed 面板装的、后来被改过；foreign 目录里有同名技能，但不是面板装的
 */
export type AgentInstallState = 'missing' | 'same' | 'old' | 'changed' | 'foreign'

export interface AgentSkillRow {
  agent: string
  /** 装到（或会装到）的完整目录 */
  path: string
  state: AgentInstallState
}

export interface AgentSkillInfo {
  targets: AgentTarget[]
  rows: AgentSkillRow[]
  portability: PortabilityInfo
}

export const AgentInstallBody = z.object({
  skill: z.string().min(1).max(100),
  agent: z.string().min(1).max(40),
  /** 「只能在面板用」的技能要用户勾了「仍要安装」 */
  force: z.boolean().optional(),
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
