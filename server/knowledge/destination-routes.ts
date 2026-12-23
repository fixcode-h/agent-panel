import { readFile } from 'node:fs/promises'
import path from 'node:path'
import type { Hono } from 'hono'
import { knowledgeContract as K } from '../../shared/api-contract/knowledge.ts'
import { t } from '../../shared/i18n.ts'
import { AGENTS_FILE } from '../../shared/knowledge/agents-block.ts'
import { promoteLessons, restoreLesson } from '../../shared/knowledge/destination.ts'
import {
  agentsPreviewOf,
  checkSkillDraft,
  destinationView,
  pickLessons,
  skillDraftFor,
} from '../../shared/knowledge/destination-view.ts'
import { lessonSuggestions } from '../../shared/knowledge/lifecycle.ts'
import type { Agent, Project } from '../../shared/schema.ts'
import { missingPaths, readKnowledgeHits } from '../knowledge-hits.ts'
import { untrackedText, writeTracked } from '../project-data/index.ts'
import type { ProjectLessonApi } from '../projects/lesson-routes.ts'
import { enqueueWrite, loadProjectLessons } from '../projects/lessons.ts'
import { dropSkillLesson, listKnowledgeSkills, writeKnowledgeSkill } from './skills.ts'

interface Deps {
  projects: { get(id: string): Promise<Project | null> }
  agents: { list(): Promise<Agent[]> }
}

/** 只写项目根目录的 AGENTS.md（2026-11-28 用户定）：不碰全局的、不写 CLAUDE.md */
const agentsFileOf = (p: Project) => (p.path ? path.join(p.path, AGENTS_FILE) : '')
/** 做成了、只是有一件要用户补的（没记进 P4）：接在后面一起说 */
const withNote = (info: string, note = '') => (note ? t('{info}。{note}', { info, note }) : info)
const readText = (file: string) => (file ? readFile(file, 'utf8').catch(() => '') : Promise.resolve(''))

/**
 * 知识页「去处」（shared/knowledge/destination.ts、ADR 0087）：按去处分组列教训；打包成技能、写进项目 AGENTS.md
 * 都由面板机械地写文件，写完把来源教训标成已沉淀（记下沉淀到哪和当时「推了还犯」的次数），不靠 Agent 的回复。
 * 用户点的按钮就是确认；写 AGENTS.md 前界面先拿预览给用户看
 */
export function destinationRoutes(app: Hono, lessons: ProjectLessonApi, deps: Deps) {
  const ctx = async (id: string) => {
    const p = await deps.projects.get(id)
    if (!p) return null
    const agents = await deps.agents.list()
    return { p, agents, lessons: (await loadProjectLessons(p, agents)).lessons }
  }

  app.get('/projects/:id/knowledge/destinations', async (c) => {
    const x = await ctx(c.req.param('id'))
    if (!x) return c.json({ error: t('项目不存在') }, 404)
    const [hits, skills, agentsText] = await Promise.all([
      readKnowledgeHits(x.p.id),
      listKnowledgeSkills(x.p, x.agents),
      readText(agentsFileOf(x.p)),
    ])
    const stale = x.p.path ? await missingPaths(x.p.path, x.lessons) : {}
    const suggestions = lessonSuggestions(x.lessons, hits.lessons, stale)
    return c.json(destinationView(x.lessons, hits.lessons, suggestions, agentsText, skills))
  })

  app.post('/projects/:id/knowledge/skill-draft', async (c) => {
    const x = await ctx(c.req.param('id'))
    if (!x) return c.json({ error: t('项目不存在') }, 404)
    const body = K.skillDraft.body.safeParse(await c.req.json().catch(() => null))
    if (!body.success) return c.json({ error: t('请求格式不对') }, 400)
    const picked = pickLessons(x.lessons, body.data.lessonIds)
    if (typeof picked === 'string') return c.json({ error: picked }, 400)
    return c.json(skillDraftFor(picked, body.data.label, await listKnowledgeSkills(x.p, x.agents)))
  })

  app.post('/projects/:id/knowledge/skills', async (c) => {
    const x = await ctx(c.req.param('id'))
    if (!x) return c.json({ error: t('项目不存在') }, 404)
    const body = K.writeSkill.body.safeParse(await c.req.json().catch(() => null))
    if (!body.success) return c.json({ ok: false, info: t('技能的名字、说明或正文不对') })
    const bad = checkSkillDraft(x.lessons, body.data)
    if (bad) return c.json({ ok: false, info: bad })
    const saved = await writeKnowledgeSkill(x.p, x.agents, body.data)
    if (typeof saved === 'string') return c.json({ ok: false, info: saved })
    const hits = (await readKnowledgeHits(x.p.id)).lessons
    const at = new Date().toISOString()
    const r = await lessons.mutate(x.p.id, (ls) =>
      promoteLessons(ls, body.data.lessons, { kind: 'skill', ref: saved.name, at }, hits),
    )
    const info = t('已写入技能 {name}（{file}）', { name: saved.name, file: saved.file })
    return c.json(r.ok ? { ...r, info: withNote(info, saved.untracked) } : r)
  })

  app.post('/projects/:id/knowledge/agents-preview', async (c) => {
    const x = await ctx(c.req.param('id'))
    if (!x) return c.json({ error: t('项目不存在') }, 404)
    const file = agentsFileOf(x.p)
    if (!file) return c.json({ error: t('这个项目没有目录，写不了 AGENTS.md') }, 400)
    const body = K.agentsPreview.body.safeParse(await c.req.json().catch(() => null))
    if (!body.success) return c.json({ error: t('请求格式不对') }, 400)
    const picked = pickLessons(x.lessons, body.data.lessonIds)
    if (typeof picked === 'string') return c.json({ error: picked }, 400)
    return c.json(agentsPreviewOf(AGENTS_FILE, await readText(file), picked))
  })

  app.post('/projects/:id/knowledge/agents', async (c) => {
    const x = await ctx(c.req.param('id'))
    if (!x) return c.json({ error: t('项目不存在') }, 404)
    const file = agentsFileOf(x.p)
    if (!file) return c.json({ ok: false, info: t('这个项目没有目录，写不了 AGENTS.md') })
    const body = K.writeAgents.body.safeParse(await c.req.json().catch(() => null))
    if (!body.success) return c.json({ ok: false, info: t('请求格式不对') })
    const picked = pickLessons(x.lessons, body.data.lessonIds)
    if (typeof picked === 'string') return c.json({ ok: false, info: picked })
    let untracked = ''
    const wrote = await enqueueWrite(file, async () => {
      const pv = agentsPreviewOf(AGENTS_FILE, await readText(file), picked)
      if (pv.over)
        return t('写进去后面板那一段有 {n} 条、{c} 字，超过上限：先把旧条目打包成技能或转成钩子', {
          n: pv.rules,
          c: pv.chars,
        })
      untracked = untrackedText(await writeTracked(file, pv.after))
      return ''
    })
    if (wrote) return c.json({ ok: false, info: wrote })
    const hits = (await readKnowledgeHits(x.p.id)).lessons
    const at = new Date().toISOString()
    const r = await lessons.mutate(x.p.id, (ls) =>
      promoteLessons(ls, body.data.lessonIds, { kind: 'agents', ref: AGENTS_FILE, at }, hits),
    )
    const info = t('已写进项目根目录的 AGENTS.md（{n} 条）', { n: picked.length })
    return c.json(r.ok ? { ...r, info: withNote(info, untracked) } : r)
  })

  app.post('/projects/:id/knowledge/restore', async (c) => {
    const x = await ctx(c.req.param('id'))
    if (!x) return c.json({ error: t('项目不存在') }, 404)
    const body = K.restore.body.safeParse(await c.req.json().catch(() => null))
    if (!body.success) return c.json({ ok: false, info: t('请求格式不对') })
    const l = x.lessons.find((y) => y.id === body.data.lessonId)
    if (!l) return c.json({ ok: false, info: t('这条教训已经不在了') })
    if (l.promotedTo?.kind === 'skill' && l.promotedTo.ref) await dropSkillLesson(x.p, x.agents, l.promotedTo.ref, l.id)
    const r = await lessons.mutate(x.p.id, (ls) => restoreLesson(ls, l.id))
    return c.json(r.ok ? { ...r, info: t('已恢复单条推送') } : r)
  })
}
