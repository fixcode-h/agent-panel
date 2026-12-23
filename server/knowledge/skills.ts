import { readdir, readFile } from 'node:fs/promises'
import path from 'node:path'
import { joinPath } from '../../shared/doc-root.ts'
import {
  KnowledgeSkillMeta,
  renderSkillFile,
  skillFileBody,
  type KnowledgeSkill,
  type KnowledgeSkillDraft,
} from '../../shared/knowledge/skill-draft.ts'
import type { Agent } from '../../shared/schema.ts'
import { untrackedText, writeTracked } from '../project-data/index.ts'
import { enqueueWrite, projectDocBase } from '../projects/lessons.ts'
import { KNOWLEDGE_DIR, knowledgeBase, type KnowledgeProject } from '../projects/knowledge-place.ts'

/**
 * 项目技能（由教训打包，shared/knowledge/skill-draft.ts）：一个技能一个目录，SKILL.md 是标准格式（拷进 .claude/skills 也能用），
 * skill.json 记来源教训。随仓库时在项目文档目录的 agent-knowledge/skills/，否则在数据目录 knowledge/<项目>/skills/，
 * 和教训、经验放在一起（server/projects/knowledge-place.ts）。写文件走 writeTracked：在 P4 工作区里先签出、新文件 add
 */
const SKILLS_DIR = 'skills'
const META = 'skill.json'
const SKILL_MD = 'SKILL.md'

export async function knowledgeSkillsDir(project: KnowledgeProject, agents: Agent[]): Promise<string | undefined> {
  const k = await knowledgeBase(project, agents, projectDocBase)
  if (!k) return undefined
  return k.inRepo ? joinPath(k.base, `${KNOWLEDGE_DIR}/${SKILLS_DIR}`) : path.join(k.base, SKILLS_DIR)
}

/** 给人看的位置：在项目目录里的写相对路径 */
const shown = (project: KnowledgeProject, file: string) => {
  const root = project.path?.trim()
  const rel = root ? path.relative(root, file) : ''
  return rel && !rel.startsWith('..') && !path.isAbsolute(rel) ? rel.split(path.sep).join('/') : file
}

/** 这个项目的全部技能；格式不对的目录跳过（手动删改坏了的不挡推送） */
export async function listKnowledgeSkills(project: KnowledgeProject, agents: Agent[]): Promise<KnowledgeSkill[]> {
  const dir = await knowledgeSkillsDir(project, agents)
  if (!dir) return []
  const names = await readdir(dir).catch(() => [] as string[])
  const out: KnowledgeSkill[] = []
  for (const name of names.sort()) {
    const meta = KnowledgeSkillMeta.safeParse(
      JSON.parse((await readFile(path.join(dir, name, META), 'utf8').catch(() => '')) || 'null'),
    )
    const md = await readFile(path.join(dir, name, SKILL_MD), 'utf8').catch(() => '')
    if (!meta.success || !md) continue
    out.push({ ...meta.data, body: skillFileBody(md), file: shown(project, path.join(dir, name, SKILL_MD)) })
  }
  return out
}

/** 写一个技能（同名覆盖，来源教训取并集）；返回写好的技能，untracked 是没记进 P4 时给用户看的一句 */
export async function writeKnowledgeSkill(
  project: KnowledgeProject,
  agents: Agent[],
  draft: KnowledgeSkillDraft,
): Promise<(KnowledgeSkill & { untracked?: string }) | string> {
  const dir = await knowledgeSkillsDir(project, agents)
  if (!dir) return '这个项目没有目录，存不了技能'
  const home = path.join(dir, draft.name)
  return enqueueWrite(home, async () => {
    const old = KnowledgeSkillMeta.safeParse(
      JSON.parse((await readFile(path.join(home, META), 'utf8').catch(() => '')) || 'null'),
    )
    const now = new Date().toISOString()
    const meta: KnowledgeSkillMeta = {
      name: draft.name,
      description: draft.description,
      lessons: [...new Set([...(old.success ? old.data.lessons : []), ...draft.lessons])],
      createdAt: old.success ? old.data.createdAt : now,
      updatedAt: now,
    }
    const md = await writeTracked(path.join(home, SKILL_MD), renderSkillFile(draft))
    const json = await writeTracked(path.join(home, META), `${JSON.stringify(meta, null, 2)}\n`)
    const untracked = untrackedText(md ?? json)
    return {
      ...meta,
      body: draft.body.trim(),
      file: shown(project, path.join(home, SKILL_MD)),
      ...(untracked && { untracked }),
    }
  })
}

/** 恢复单条推送时：把这条教训从它所在技能的来源里拿掉（技能正文不动，用户自己决定删不删那一节） */
export async function dropSkillLesson(project: KnowledgeProject, agents: Agent[], name: string, lessonId: string) {
  const dir = await knowledgeSkillsDir(project, agents)
  if (!dir) return
  const home = path.join(dir, name)
  await enqueueWrite(home, async () => {
    const meta = KnowledgeSkillMeta.safeParse(
      JSON.parse((await readFile(path.join(home, META), 'utf8').catch(() => '')) || 'null'),
    )
    if (!meta.success || !meta.data.lessons.includes(lessonId)) return
    const next = { ...meta.data, lessons: meta.data.lessons.filter((x) => x !== lessonId) }
    await writeTracked(path.join(home, META), `${JSON.stringify(next, null, 2)}\n`)
  })
}
