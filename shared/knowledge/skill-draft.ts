import { z } from 'zod'
import { hash53 } from '../hash.ts'
import type { ProjectLesson } from '../schema.ts'

/**
 * 教训打包成项目技能（知识页「去处 → 打包成技能」，2026-11-28）：同一主题的几条教训合成一个 SKILL.md。
 * 技能文件放项目知识目录的 skills/<名字>/（随仓库时 docs/agent-knowledge/skills/），旁边的 skill.json 记来源教训。
 * 推送不另造：来源教训的触发键（paths、命令、报错指纹）就是技能的触发条件，push-lessons 钩子对上其中任何一条时
 * 把整份技能推过去（server/hooks/knowledge-push.ts），同一个对话只推一次。
 * 草稿由面板机械地拼，用户可以直接写入，也可以写入后让 Agent 润色正文。SKILL.md 是发给 Agent 的，不翻译
 */

/** 技能名：小写字母、数字、连字符；和 Claude Code 等 CLI 的技能名规则一致，拷到 .claude/skills 也能用 */
export const SKILL_NAME_RE = /^[a-z0-9][a-z0-9-]{1,47}$/
/** 技能正文上限：和自带技能的入口上限一致（ADR 0083） */
export const KNOWLEDGE_SKILL_MAX = 8000

export const KnowledgeSkillMeta = z.object({
  name: z.string().regex(SKILL_NAME_RE),
  description: z.string().max(300).default(''),
  /** 来源教训的 id：这些教训对上时推这个技能 */
  lessons: z.array(z.string()).max(50).default([]),
  createdAt: z.string().default(''),
  updatedAt: z.string().default(''),
})
export type KnowledgeSkillMeta = z.infer<typeof KnowledgeSkillMeta>

/** 一个技能的完整信息：元数据 + 正文（SKILL.md 去掉开头的 frontmatter） */
export interface KnowledgeSkill extends KnowledgeSkillMeta {
  body: string
  /** 相对项目根（随仓库时）或绝对路径（数据目录）：界面显示存在哪 */
  file: string
}

/** 写入请求：界面上改过的名字、说明和正文 */
export const KnowledgeSkillDraft = z.object({
  name: z.string().regex(SKILL_NAME_RE),
  description: z.string().trim().min(1).max(300),
  lessons: z.array(z.string()).min(1).max(50),
  body: z.string().trim().min(1).max(KNOWLEDGE_SKILL_MAX),
})
export type KnowledgeSkillDraft = z.infer<typeof KnowledgeSkillDraft>

/** 来源教训的触发键合起来：界面上显示「什么时候推」 */
export function skillTriggers(lessons: Pick<ProjectLesson, 'paths' | 'triggers'>[]) {
  const uniq = (xs: string[]) => [...new Set(xs.map((x) => x.trim()).filter(Boolean))]
  return {
    paths: uniq(lessons.flatMap((l) => l.paths)),
    commands: uniq(lessons.flatMap((l) => l.triggers.commands)),
    errors: lessons.reduce((n, l) => n + l.triggers.errors.length, 0),
  }
}

/** 组名转技能名：目录、命令转成 kebab；只有中文的（标签）用哈希兜底，界面上可以改 */
export function skillNameOf(label: string, taken: string[] = []): string {
  const ascii = label
    .toLowerCase()
    .replace(/^#/, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 36)
  const base = ascii.length >= 2 ? `${ascii}-rules` : `rules-${hash53(label).slice(0, 6)}`
  let name = base
  for (let i = 2; taken.includes(name); i++) name = `${base}-${i}`
  return name
}

const oneLine = (s: string) => s.replace(/\s+/g, ' ').trim()

/** 什么时候用（给模型看的一句话）：按触发键拼 */
export function skillDescription(lessons: Pick<ProjectLesson, 'paths' | 'triggers'>[], label: string): string {
  const tr = skillTriggers(lessons)
  const parts = [
    tr.paths.length ? `改 ${tr.paths.slice(0, 3).join('、')}${tr.paths.length > 3 ? ' 等' : ''}` : '',
    tr.commands.length ? `跑 ${tr.commands.slice(0, 2).join('、')}` : '',
  ].filter(Boolean)
  return `${parts.length ? parts.join(' 或 ') : `做 ${label.replace(/^#/, '')} 相关的改动`}时（由 ${lessons.length} 条项目教训打包）`.slice(
    0,
    300,
  )
}

/** 正文：每条教训一节，做法在前，错的做法、管的文件、起因跟着；末尾注明来源 id */
export function skillBody(lessons: ProjectLesson[], label: string): string {
  const topic = label.replace(/^#/, '')
  const sections = lessons.map((l, i) =>
    [
      `## ${i + 1}. ${l.title}`,
      l.rule.trim(),
      l.wrong && `- 错的做法：${oneLine(l.wrong)}`,
      l.paths.length ? `- 管的文件：${l.paths.map((p) => `\`${p}\``).join('、')}` : '',
      l.triggers.commands.length
        ? `- 跑这些命令前要想到它：${l.triggers.commands.map((c) => `\`${c}\``).join('、')}`
        : '',
      l.cause && `- 起因：${oneLine(l.cause)}`,
    ]
      .filter(Boolean)
      .join('\n'),
  )
  return [
    `# ${topic} 的规则`,
    `这些规则来自这个项目里返工过、被纠正过的地方，改到 ${topic} 时照做。`,
    ...sections,
    `<!-- 来源教训：${lessons.map((l) => l.id).join(' ')}（Agent 面板维护，删掉这行不影响使用） -->`,
  ].join('\n\n')
}

/** 一组教训的技能草稿 */
export function skillDraft(lessons: ProjectLesson[], label: string, taken: string[] = []): KnowledgeSkillDraft {
  return {
    name: skillNameOf(label, taken),
    description: skillDescription(lessons, label),
    lessons: lessons.map((l) => l.id),
    body: skillBody(lessons, label).slice(0, KNOWLEDGE_SKILL_MAX),
  }
}

/** SKILL.md 全文：标准 frontmatter + 正文 */
export function renderSkillFile(d: Pick<KnowledgeSkillDraft, 'name' | 'description' | 'body'>): string {
  return `---\nname: ${d.name}\ndescription: ${oneLine(d.description)}\n---\n\n${d.body.trim()}\n`
}

/** 读 SKILL.md：去掉 frontmatter 只留正文 */
export function skillFileBody(text: string): string {
  return text
    .replace(/\r\n/g, '\n')
    .replace(/^---\n[\s\S]*?\n---\n/, '')
    .trim()
}

/** 推给 Agent 的那段话：哪条教训对上了、整份技能正文 */
export function knowledgeSkillPushText(s: Pick<KnowledgeSkill, 'name' | 'body'>, because: string): string {
  return `【面板】${because}，这是这个项目的技能 ${s.name}（由项目教训打包），照它做：\n\n${s.body}`
}
