/**
 * 项目经验的接口契约（写法见 ./define.ts；服务端 server/experience/routes.ts）：列表、加、改、应用评审的
 * 精简写法、按原样写回、AI 评审、命中记录，以及对话标题栏「立即学经验」手动学一次（server/experience/learn.ts）。
 * 学经验和评审会起 CLI 调模型，不进契约探查（probe.ts）
 */
import { z } from 'zod'
import { LearnResult, ProjectExperience } from '../experience.ts'
import type { ExperienceListView, ExperienceReviewView } from '../experience.ts'
import type { KnowledgeHitsView } from '../knowledge-hits.ts'
import { endpoint, shaped } from './define.ts'

const Items = z.looseObject({ items: z.array(ProjectExperience) })
/** 页面上能改的那几项 */
const Edit = ProjectExperience.pick({ kind: true, title: true, body: true, keywords: true, paths: true, enabled: true })

export const experienceContract = {
  list: endpoint({
    method: 'GET',
    path: '/projects/:id/experience',
    res: shaped<ExperienceListView>(z.looseObject({ items: z.array(z.looseObject({})), errors: z.array(z.string()) })),
  }),
  add: endpoint({ method: 'POST', path: '/projects/:id/experience', body: Edit, res: Items }),
  update: endpoint({ method: 'PUT', path: '/projects/:id/experience/:eid', body: Edit, res: Items }),
  /** 删一批、应用评审给的精简写法 */
  apply: endpoint({
    method: 'POST',
    path: '/projects/:id/experience/apply',
    body: z.object({
      remove: z.array(z.string()).optional(),
      trim: z.array(z.object({ id: z.string(), title: z.string(), body: z.string() })).optional(),
    }),
    res: Items,
  }),
  /** 按原样写回一条（撤销删除、撤回合并）；expect 是写回前应有的 updatedAt，对不上返回 409 */
  restore: endpoint({
    method: 'POST',
    path: '/projects/:id/experience/restore',
    body: z.object({ item: ProjectExperience, expect: z.string().optional() }),
    res: Items,
  }),
  review: endpoint({
    method: 'POST',
    path: '/projects/:id/experience/review',
    body: z.object({}),
    res: shaped<ExperienceReviewView>(z.looseObject({ verdicts: z.array(z.looseObject({})) })),
  }),
  /** 经验和教训的命中记录、路径失效的条目 */
  hits: endpoint({
    method: 'GET',
    path: '/projects/:id/knowledge-hits',
    res: shaped<KnowledgeHitsView>(z.looseObject({ stale: z.looseObject({}) })),
  }),
  learnNow: endpoint({
    method: 'POST',
    path: '/tasks/:id/experience/learn',
    body: z.object({}),
    res: z.object({ result: LearnResult, message: z.string() }),
  }),
}
