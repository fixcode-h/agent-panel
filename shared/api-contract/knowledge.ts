/**
 * 知识页「去处」的接口契约（写法见 ./define.ts）：教训按去处分组、打包成项目技能、写进项目 AGENTS.md、恢复单条推送。
 * 规则都在 shared/knowledge/（destination.ts、skill-draft.ts、agents-block.ts），正式后端调同一份
 */
import { z } from 'zod'
import type { AgentsPreview } from '../knowledge/agents-block.ts'
import type { DestinationView } from '../knowledge/destination.ts'
import type { skillDraftFor } from '../knowledge/destination-view.ts'
import { CandidateAction, DistillRequest } from '../knowledge/candidate.ts'
import type { DistillResult, KnowledgeStateView } from '../knowledge/candidate.ts'
import { KnowledgeSkillDraft, type KnowledgeSkill } from '../knowledge/skill-draft.ts'
import type { Project } from '../schema.ts'
import { endpoint, shaped } from './define.ts'

/** 写入类接口的统一返回：成功时带上写好的项目（界面拿它更新教训列表） */
export const KnowledgeWriteResult = shaped<{ ok: boolean; info: string; project?: Project }>(
  z.looseObject({ ok: z.boolean(), info: z.string() }),
)

export type KnowledgeDestinations = DestinationView & { skills: KnowledgeSkill[] }

const LessonIds = z.object({ lessonIds: z.array(z.string()).min(1).max(50) })

export const knowledgeContract = {
  /** 知识候选、没配上的查询、对教训的建议（打开候选页、提炼页时拉一次，操作后再拉） */
  state: endpoint({
    method: 'GET',
    path: '/projects/:id/knowledge',
    res: shaped<KnowledgeStateView>(z.looseObject({ suggestions: z.array(z.unknown()) })),
  }),
  /** 收下（转正成教训 / 经验）或忽略一条候选；收下的是教训时带上写好的项目 */
  candidate: endpoint({
    method: 'POST',
    path: '/projects/:id/knowledge/candidates/:cid',
    body: CandidateAction,
    res: KnowledgeWriteResult,
  }),
  distill: endpoint({
    method: 'POST',
    path: '/projects/:id/knowledge/distill',
    body: DistillRequest,
    res: shaped<DistillResult>(z.looseObject({ ok: z.boolean(), info: z.string() })),
  }),
  /** 去处分组、已沉淀的教训（沉淀后又犯几次）、项目技能、AGENTS.md 那一段的条数 */
  destinations: endpoint({
    method: 'GET',
    path: '/projects/:id/knowledge/destinations',
    res: shaped<KnowledgeDestinations>(
      z.looseObject({ groups: z.array(z.unknown()), settled: z.array(z.unknown()), skills: z.array(z.unknown()) }),
    ),
  }),
  /** 一组教训的技能草稿：面板机械地拼，界面上能改名字、说明和正文 */
  skillDraft: endpoint({
    method: 'POST',
    path: '/projects/:id/knowledge/skill-draft',
    body: z.object({ lessonIds: z.array(z.string()).min(1).max(50), label: z.string().max(80) }),
    res: shaped<ReturnType<typeof skillDraftFor>>(z.looseObject({ draft: z.unknown(), triggers: z.unknown() })),
  }),
  /** 写入技能：来源教训标成「已沉淀 → 技能」 */
  writeSkill: endpoint({
    method: 'POST',
    path: '/projects/:id/knowledge/skills',
    body: KnowledgeSkillDraft,
    res: KnowledgeWriteResult,
  }),
  /** 写进项目 AGENTS.md 之前的预览：改动前后全文、写进去后那一段的条数和字数、超没超上限 */
  agentsPreview: endpoint({
    method: 'POST',
    path: '/projects/:id/knowledge/agents-preview',
    body: LessonIds,
    res: shaped<AgentsPreview>(z.looseObject({ file: z.string(), before: z.string(), after: z.string() })),
  }),
  /** 写进项目根目录的 AGENTS.md（只改面板那一段）：来源教训标成「已沉淀 → AGENTS.md」 */
  writeAgents: endpoint({
    method: 'POST',
    path: '/projects/:id/knowledge/agents',
    body: LessonIds,
    res: KnowledgeWriteResult,
  }),
  /** 恢复单条推送：沉淀后又犯了、或用户想让它单独推 */
  restore: endpoint({
    method: 'POST',
    path: '/projects/:id/knowledge/restore',
    body: z.object({ lessonId: z.string().min(1) }),
    res: KnowledgeWriteResult,
  }),
}
