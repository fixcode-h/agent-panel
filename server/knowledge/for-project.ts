/**
 * 一个项目的教训和经验怎么读、查到了怎么记命中（ADR 0114）：面板对话（server/tasks/turn-caps-knowledge.ts）
 * 和面板外的 Agent（server/external/sources/panel.ts）用同一份，两边查到的一样、命中记在同一处。
 * conv 是谁在查：顶层对话的 id，或外面会话的 id——它自己记下、还没被用户收下的教训也查得到
 */
import { findExperience } from '../../shared/experience.ts'
import type { OrchKnowledge } from '../../shared/host/knowledge.ts'
import { findLessons } from '../../shared/lessons.ts'
import type { Agent, Project } from '../../shared/schema.ts'
import { recordKnowledgeHits } from '../knowledge-hits.ts'
import { readGlobalLessons } from '../lessons.ts'
import { loadProjectExperience } from '../projects/experience.ts'
import { loadProjectLessons } from '../projects/lessons.ts'
import { getSettings } from '../settings.ts'
import { noteMiss, withConvLessons } from './agent-record.ts'

export interface KnowledgeReader {
  projectId: string
  /** 每次查都现取：别的对话刚记的、刚改的项目设置也算数。项目被删了返回空 */
  project: () => Promise<Project | null | undefined>
  agents: Agent[]
  conv: string
}

export function lessonReads({ projectId, project, agents, conv }: KnowledgeReader) {
  return {
    /** 这个对话自己记下、还没被用户收下的也在里面（第 8 条） */
    list: async () => {
      const p = await project()
      return p ? withConvLessons(projectId, (await loadProjectLessons(p, agents)).lessons, conv) : []
    },
    globals: readGlobalLessons,
    hit: (ids: string[]) => void recordKnowledgeHits(projectId, 'lessons', ids, conv),
  }
}

export function experienceReads({ projectId, project, agents, conv }: KnowledgeReader) {
  return {
    list: async () => {
      const p = await project()
      return p ? (await loadProjectExperience(p, agents)).items : []
    },
    hit: (ids: string[]) => void recordKnowledgeHits(projectId, 'experience', ids, conv),
    miss: (query: string) => noteMiss(projectId, query, conv),
  }
}

export interface ProjectKnowledge {
  lessons: Pick<NonNullable<OrchKnowledge['lessons']>, 'find'> & Pick<ReturnType<typeof lessonReads>, 'list'>
  /** 设置里关了经验时没有 */
  experience?: Pick<NonNullable<OrchKnowledge['experience']>, 'find' | 'list' | 'miss'>
}

/** 面板外查一个项目的知识：形状和面板对话里交给 knowledge_lookup 的一样 */
export async function projectKnowledge(project: Project, agents: Agent[], conv: string): Promise<ProjectKnowledge> {
  const reader = { projectId: project.id, project: async () => project, agents, conv }
  const ls = lessonReads(reader)
  const exp = (await getSettings()).experience.enabled ? experienceReads(reader) : undefined
  return {
    lessons: {
      list: ls.list,
      find: async (files, opts) => findLessons(await ls.list(), files, await ls.globals(), opts, ls.hit),
    },
    ...(exp && {
      experience: {
        list: exp.list,
        find: async (query, files) => findExperience(await exp.list(), query, files, exp.hit),
        miss: exp.miss,
      },
    }),
  }
}
