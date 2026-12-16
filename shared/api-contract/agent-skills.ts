/**
 * 「安装到 Agent」「整理 Agent 目录」的接口契约（ADR 0100，写法见 ./define.ts）。
 * 正式后端 server/skills/agent-skills-api.ts，演示后端 web/src/lib/demo/demo-agent-skills.ts
 */
import { z } from 'zod'
import { CleanupItem } from '../cli/outside-cleanup.ts'
import {
  AgentCleanupBody,
  AgentInstallBody,
  type AgentDirFinding,
  type AgentSkillInfo,
} from '../skills/agent-install.ts'
import { endpoint, shaped } from './define.ts'

export const agentSkillsContract = {
  /** 一个技能能装到哪些 Agent、各装没装、和面板的关联度 */
  info: endpoint({
    method: 'GET',
    path: '/library/agent-skills/:name',
    res: shaped<AgentSkillInfo>(
      z.looseObject({ targets: z.array(z.unknown()), rows: z.array(z.unknown()), portability: z.looseObject({}) }),
    ),
  }),
  install: endpoint({
    method: 'POST',
    path: '/library/agent-skills/install',
    body: AgentInstallBody,
    res: shaped<{ dir: string }>(z.looseObject({ dir: z.string() })),
  }),
  uninstall: endpoint({
    method: 'POST',
    path: '/library/agent-skills/uninstall',
    body: AgentInstallBody.pick({ skill: true, agent: true }),
    res: z.object({ ok: z.literal(true) }),
  }),
  /** 扫 Agent 目录里面板以前放的副本 */
  scan: endpoint({
    method: 'GET',
    path: '/library/agent-dirs',
    res: shaped<{ findings: AgentDirFinding[] }>(z.looseObject({ findings: z.array(z.unknown()) })),
  }),
  /** 升级后面板清掉了哪些以前放在面板外的东西（ADR 0104）：还没给用户看过的 */
  cleanupReport: endpoint({
    method: 'GET',
    path: '/library/outside-cleanup',
    res: z.object({ items: z.array(CleanupItem) }),
  }),
  /** 用户看过了，不再提示 */
  cleanupSeen: endpoint({
    method: 'POST',
    path: '/library/outside-cleanup/seen',
    res: z.object({ ok: z.literal(true) }),
  }),
  cleanup: endpoint({
    method: 'POST',
    path: '/library/agent-dirs/cleanup',
    body: AgentCleanupBody,
    res: shaped<{ removed: string[]; adopted: number }>(
      z.looseObject({ removed: z.array(z.string()), adopted: z.number() }),
    ),
  }),
}
