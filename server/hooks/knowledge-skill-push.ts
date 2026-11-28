import type { PushHit } from '../../shared/knowledge/push.ts'
import { knowledgeSkillPushText, type KnowledgeSkill } from '../../shared/knowledge/skill-draft.ts'
import type { Agent, Project, ProjectLesson } from '../../shared/schema.ts'
import { listKnowledgeSkills } from '../knowledge/skills.ts'

/**
 * push-lessons 钩子里「已沉淀成技能」的那部分（知识页「去处」，ADR 0087）：
 * 打包进技能的教训不再单条推，但触发键还是它们的——对上其中任何一条时把整份技能推过去，同一个对话一个技能只推一次。
 * 这样技能不用另造触发条件，命中、反馈（帮上 / 推了还犯）也照样记在来源教训上，知识页能算「沉淀后又犯了几次」
 */

/** 技能最多隔这么久重读一次（和教训一样） */
const RELOAD_MS = 2000

/** 已沉淀的教训当成生效的拿去匹配：只有沉淀到技能的才推（AGENTS.md 常驻在上下文里，不用推） */
export function skillMembers(lessons: ProjectLesson[]): ProjectLesson[] {
  return lessons
    .filter((l) => l.enabled && l.status === 'promoted' && l.promotedTo?.kind === 'skill' && l.promotedTo.ref)
    .map((l) => ({ ...l, status: 'active' as const }))
}

/** 写进 AGENTS.md 的教训：只拿来判「沉淀后又犯」（报错对上就算） */
export function agentsMembers(lessons: ProjectLesson[]): ProjectLesson[] {
  return lessons
    .filter((l) => l.enabled && l.status === 'promoted' && l.promotedTo?.kind === 'agents')
    .map((l) => ({ ...l, status: 'active' as const }))
}

export interface SkillDelivery {
  /** 推给模型的段落 */
  texts: string[]
  /** 推出去的技能里所有来源教训：加进「推过」集合，单条不再推 */
  seenIds: string[]
  /** 这次真正对上的来源教训：记命中、等反馈 */
  hitIds: string[]
  /** 标到工具行上的标签 */
  tags: PushHit[]
  /** 技能文件不在了的来源教训：退回成单条推 */
  orphans: PushHit[]
}

export function skillPush(c: { project: Project; agents: Agent[] }) {
  let loaded = 0
  let skills: KnowledgeSkill[] = []
  const load = async () => {
    if (Date.now() - loaded < RELOAD_MS) return
    loaded = Date.now()
    skills = await listKnowledgeSkills(c.project, c.agents).catch(() => [])
  }

  /** 把对上的来源教训按技能分组；seen 里已经有 skill:<名字> 的跳过 */
  const deliver = async (hits: PushHit[], members: ProjectLesson[], seen: Set<string>): Promise<SkillDelivery> => {
    const out: SkillDelivery = { texts: [], seenIds: [], hitIds: [], tags: [], orphans: [] }
    if (!hits.length) return out
    await load()
    const refOf = new Map(members.map((l) => [l.id, l.promotedTo?.ref ?? '']))
    const byName = new Map(skills.map((s) => [s.name, s]))
    const done = new Set<string>()
    for (const h of hits) {
      const name = refOf.get(h.id) ?? ''
      const skill = byName.get(name)
      if (!skill) {
        out.orphans.push(h)
        continue
      }
      if (seen.has(`skill:${name}`) && !done.has(name)) continue
      out.hitIds.push(h.id)
      out.tags.push({ ...h, title: `${skill.name}：${h.title}` })
      if (done.has(name)) continue
      done.add(name)
      out.seenIds.push(`skill:${name}`, ...members.filter((l) => refOf.get(l.id) === name).map((l) => l.id))
      out.texts.push(knowledgeSkillPushText(skill, `「${h.title}」对上了`))
    }
    return out
  }
  return { deliver }
}
