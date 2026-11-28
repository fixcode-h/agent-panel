import { t } from '../i18n.ts'
import type { KnowledgeHits } from '../knowledge-hits.ts'
import type { ProjectLesson } from '../schema.ts'
import { AGENTS_FILE, agentsOver, readAgentsBlock, withAgentsRules, type AgentsPreview } from './agents-block.ts'
import type { LessonSuggestion } from './candidate.ts'
import { DESTINATION_RULES, destinations, settledLessons, type DestinationView } from './destination.ts'
import { skillDraft, skillTriggers, type KnowledgeSkill, type KnowledgeSkillDraft } from './skill-draft.ts'

/**
 * 知识页「去处」几个接口的共用逻辑：正式后端（server/knowledge/destination-routes.ts）和演示后端
 * （web/src/lib/demo/demo-destination.ts）都调这里，只有读写文件各管各的
 */

/** 去处页一次拿全：分组、已沉淀、AGENTS.md 那一段的条数、项目技能 */
export function destinationView(
  lessons: ProjectLesson[],
  hits: KnowledgeHits,
  suggestions: LessonSuggestion[],
  agentsText: string,
  skills: KnowledgeSkill[],
): DestinationView & { skills: KnowledgeSkill[] } {
  const block = readAgentsBlock(agentsText)
  return {
    groups: destinations(lessons, hits, suggestions, block.lines.length),
    settled: settledLessons(lessons, hits),
    agents: {
      file: AGENTS_FILE,
      rules: block.lines.length,
      chars: block.chars,
      maxRules: DESTINATION_RULES.agentsMaxRules,
      maxChars: DESTINATION_RULES.agentsMaxChars,
    },
    skills,
  }
}

/** 按 id 取教训，保持传入的顺序；找不到的返回错误说明 */
export function pickLessons(lessons: ProjectLesson[], ids: string[]): ProjectLesson[] | string {
  const byId = new Map(lessons.map((l) => [l.id, l]))
  const out = ids.map((id) => byId.get(id)).filter((l): l is ProjectLesson => !!l)
  if (out.length !== ids.length) return t('有 {n} 条教训已经不在了，刷新后再试', { n: ids.length - out.length })
  return out
}

/** 技能草稿 + 会写到哪：名字避开已有技能（同名会覆盖，草稿上用户还能改回去） */
export function skillDraftFor(lessons: ProjectLesson[], label: string, skills: KnowledgeSkill[]) {
  return {
    draft: skillDraft(
      lessons,
      label,
      skills.map((s) => s.name),
    ),
    triggers: skillTriggers(lessons),
  }
}

/** AGENTS.md 写入预览：前后全文、写进去后的条数和字数 */
export function agentsPreviewOf(file: string, text: string, lessons: ProjectLesson[]): AgentsPreview {
  const after = withAgentsRules(text, lessons)
  return { file, before: text, after, ...agentsOver(after) }
}

/** 写入技能前查一遍：来源教训都还在 */
export function checkSkillDraft(lessons: ProjectLesson[], d: KnowledgeSkillDraft): string {
  const r = pickLessons(lessons, d.lessons)
  return typeof r === 'string' ? r : ''
}
