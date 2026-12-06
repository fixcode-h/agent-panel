/**
 * 「安装到 Agent」「整理 Agent 目录」的接口契约（ADR 0100，写法见 ./define.ts）。
 * 正式后端 server/skills/agent-skills-api.ts，演示后端 web/src/lib/demo/demo-agent-skills.ts
 */
import { z } from 'zod'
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
  /** 扫 Agent 目录里面板以前放的副本；edited：这次升级换掉的改过的自带技能（只给一次） */
  scan: endpoint({
    method: 'GET',
    path: '/library/agent-dirs',
    res: shaped<{ findings: AgentDirFinding[]; edited: string[] }>(
      z.looseObject({ findings: z.array(z.unknown()), edited: z.array(z.string()) }),
    ),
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
