import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { t } from '../../../shared/i18n.ts'
import { writtenOf, type Written } from '../../../shared/knowledge/history/written.ts'
import { projectSkillRepos } from '../../../shared/projects/skills.ts'
import type { Agent, GlobalLesson, Project, ProjectLesson } from '../../../shared/schema.ts'
import { skillBodyOf } from '../../../shared/skills/push-text.ts'
import { entries } from '../../bundled-skills.ts'
import { readGlobalLessons } from '../../lessons.ts'
import { loadProjectLessons } from '../../projects/lessons.ts'
import { sharedRulesBody } from '../../shared-doc/index.ts'
import { panelSkillStore } from '../../skills/config.ts'
import { skillsIn } from '../../skills/run-skills.ts'
import { listKnowledgeSkills } from '../skills.ts'

const read = (file: string) => readFile(file, 'utf8').catch(() => '')

/** 一个目录下的全部技能（`<名字>/SKILL.md`） */
async function skillsUnder(root: string): Promise<[name: string, md: string][]> {
  if (!existsSync(root)) return []
  return Promise.all((await skillsIn(root)).map(async (n) => [n, await read(path.join(root, n, 'SKILL.md'))] as const))
}

/**
 * Agent 在这个项目里本来就看得到的规矩：说明文件、通用约定、技能、已有的教训。
 * 找到的要求先和它们对一遍，写着的不用再记（记了也没用——不是没写，是没在动手前看到）
 */
export async function writtenRules(project: Project, agents: Agent[]): Promise<Written[]> {
  const out: Written[] = []
  const root = project.path.trim()
  if (root) for (const f of ['AGENTS.md', 'CLAUDE.md']) out.push(...writtenOf(f, await read(path.join(root, f))))
  out.push(...writtenOf(t('通用约定'), await sharedRulesBody()))

  // 同名的只算一次：用户自己的、项目里的盖过自带的，和 Agent 实际用到的一致
  const skills = new Map<string, string>()
  const add = (name: string, md: string) => void (md && !skills.has(name) && skills.set(name, md))
  for (const s of await listKnowledgeSkills(project, agents)) add(s.name, s.body)
  if (root)
    for (const repo of projectSkillRepos())
      for (const [n, md] of await skillsUnder(path.join(root, repo.dir))) add(n, md)
  for (const [n, md] of await skillsUnder(panelSkillStore())) add(n, md)
  for (const e of await entries()) add(e.name, e.files.get('SKILL.md')?.toString('utf8') ?? '')
  for (const [name, md] of skills) out.push(...writtenOf(t('{name} 技能', { name }), skillBodyOf(md)))

  const lesson = (label: string) => (l: ProjectLesson | GlobalLesson) =>
    l.enabled ? [{ label, text: [l.title, l.rule].filter(Boolean).join('：') }] : []
  out.push(...(await loadProjectLessons(project, agents)).lessons.flatMap(lesson(t('已有的教训'))))
  out.push(...(await readGlobalLessons()).flatMap(lesson(t('全局教训'))))
  return out
}
