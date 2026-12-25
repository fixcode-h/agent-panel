import type { ExperienceEdit, ProjectExperience } from '@shared/experience'
import type { DistillRequest } from '@shared/knowledge/candidate'
import { experienceContract as E } from '@shared/api-contract/experience'
import { knowledgeContract as K } from '@shared/api-contract/knowledge'
import { knowledgeHistoryContract as H } from '@shared/api-contract/knowledge-history'
import type { HistoryEdit, HistoryScan } from '@shared/knowledge/history/types'
import type { KnowledgeSkillDraft } from '@shared/knowledge/skill-draft'
import { call } from './api/call'

/**
 * 项目经验的接口（server/experience/routes.ts）：列表、加、改、删一批 / 应用评审的精简写法、AI 评审。
 * 单独一个文件：api.ts 到了行数上限。
 */

export const experienceApi = {
  list: (id: string) => call(E.list, { params: { id } }),
  add: (id: string, e: ExperienceEdit) => call(E.add, { params: { id }, body: e }),
  update: (id: string, eid: string, e: ExperienceEdit) => call(E.update, { params: { id, eid }, body: e }),
  apply: (id: string, input: { remove?: string[]; trim?: { id: string; title: string; body: string }[] }) =>
    call(E.apply, { params: { id }, body: input }),
  /** 按原样写回一条（撤销删除、撤回合并）；expect 是写回前应有的 updatedAt，对不上返回 409 */
  restore: (id: string, item: ProjectExperience, expect?: string) =>
    call(E.restore, { params: { id }, body: { item, expect } }),
  review: (id: string) => call(E.review, { params: { id }, body: {} }),
  /** 经验和教训的命中记录、路径失效的条目（设置页按「很久没用上」排序、标过期） */
  hits: (id: string) => call(E.hits, { params: { id } }),
  /** 对话标题栏「立即学经验」：taskId 是顶层对话，学完才回 */
  learnNow: (taskId: string) => call(E.learnNow, { params: { id: taskId }, body: {} }),
}

/**
 * 知识候选、没配上的查询、对教训的建议和提炼（shared/knowledge/candidate.ts 的契约）。
 * 打开候选页、提炼页时拉一次，操作后再拉，不轮询
 */
export const knowledgeApi = {
  state: (id: string) => call(K.state, { params: { id } }),
  candidate: (id: string, cid: string, action: 'accept' | 'dismiss') =>
    call(K.candidate, { params: { id, cid }, body: { action } }),
  distill: (id: string, req: DistillRequest) => call(K.distill, { params: { id }, body: req }),
  /** 「去处」（shared/api-contract/knowledge.ts）：分组、技能草稿、写技能、AGENTS.md 预览和写入、恢复单条推送 */
  destinations: (id: string) => call(K.destinations, { params: { id } }),
  skillDraft: (id: string, lessonIds: string[], label: string) =>
    call(K.skillDraft, { params: { id }, body: { lessonIds, label } }),
  writeSkill: (id: string, d: KnowledgeSkillDraft) => call(K.writeSkill, { params: { id }, body: d }),
  agentsPreview: (id: string, lessonIds: string[]) => call(K.agentsPreview, { params: { id }, body: { lessonIds } }),
  writeAgents: (id: string, lessonIds: string[]) => call(K.writeAgents, { params: { id }, body: { lessonIds } }),
  restore: (id: string, lessonId: string) => call(K.restore, { params: { id }, body: { lessonId } }),
}

/** 「从以前的对话里找」（server/knowledge/history/routes.ts）：找的过程在后台跑，有进展时服务端通知这一页重取 */
export const historyApi = {
  view: (id: string) => call(H.view, { params: { id } }),
  scan: (id: string, mode: HistoryScan['mode']) => call(H.scan, { params: { id }, body: { mode } }),
  record: (id: string, ids: string[]) => call(H.record, { params: { id }, body: { ids } }),
  edit: (id: string, iid: string, e: HistoryEdit) => call(H.edit, { params: { id, iid }, body: e }),
}
