import { t } from '../i18n.ts'
import type { KnowledgeHit, KnowledgeHits } from '../knowledge-hits.ts'
import type { LessonPromotion, ProjectLesson } from '../schema.ts'
import type { LessonSuggestion } from './candidate.ts'
import { lessonPrefixes } from './distill.ts'

/**
 * 知识页「去处」（2026-11-28 用户定：教训优先打包成技能，必要的才写进项目的 AGENTS.md）：
 * 面板逐条算每条教训该沉淀到哪，按去处分组列给用户。只看命中记录、反馈计数、触发键和标签，不调模型、不看回复文字。
 * 判断按顺序，先对上的为准：
 * 1. 钩子：推了还犯、而且错的做法能用命令认出来（跑之前直接拦，最省）；
 * 2. 停用：管的路径不在了、很久没用上（沿用 lifecycle 的建议）；
 * 3. 技能：同一个主题（标签、目录、命令）攒了好几条、推过好几次的，打包成一个项目技能，用到时整份推；
 * 4. AGENTS.md：凑不成技能、又是所有改动都适用（没有文件和命令可挂）、在多个对话里帮上过的，才常驻；
 * 其余保持单条教训。阈值都在 DESTINATION_RULES，回放数据攒够了再调
 */
export const DESTINATION_RULES = {
  /** 推了还犯几次、又认得出命令的，建议转成钩子 */
  hookViolated: 2,
  /** 一组至少几条才打包成技能 */
  skillMin: 3,
  /** 一组合计至少推过几次（证明真的常用到） */
  skillPushes: 3,
  /** 写进 AGENTS.md：至少在几个对话里用上、帮上几次（置顶的不看次数） */
  agentsConvs: 3,
  agentsHelped: 2,
  /** 面板在 AGENTS.md 里那一段最多几条、多少字：每次对话都读，最贵 */
  agentsMaxRules: 15,
  agentsMaxChars: 1500,
} as const

export type DestinationKind = 'skill' | 'agents' | 'hook' | 'stale'

export interface DestinationGroup {
  kind: DestinationKind
  /** 分组的键：技能组是 tag:/path:/cmd: 开头，其余就是 kind */
  key: string
  /** 给人看的组名：技能组是标签、目录或命令，其余为空（界面按 kind 显示） */
  label: string
  lessonIds: string[]
  /** 给人看的一句理由（已翻译） */
  why: string
}

/** 已经沉淀的教训：沉淀后又犯了多少次 */
export interface SettledLesson {
  id: string
  title: string
  to: LessonPromotion
  /** 沉淀后又犯的次数（命中记录的 violated 减去沉淀那一刻的） */
  regressed: number
}

export interface DestinationView {
  groups: DestinationGroup[]
  settled: SettledLesson[]
  /** 项目 AGENTS.md 里面板那一段现在几条、多少字，和上限 */
  agents: { file: string; rules: number; chars: number; maxRules: number; maxChars: number }
}

const NO_HIT: KnowledgeHit = { count: 0, lastAt: '', taskIds: [], helped: 0, violated: 0, missed: 0 }
const hitOf = (hits: KnowledgeHits, id: string) => hits[id] ?? NO_HIT

/** 还没沉淀、开着的教训 */
const live = (lessons: ProjectLesson[]) => lessons.filter((l) => l.enabled && l.status !== 'promoted')

/** glob 的目录部分：到第一个通配符为止，最多取两层（src/cart/** → src/cart，src/cart/a.ts → src/cart）；只有一层的不算主题 */
export function pathTopic(glob: string): string {
  const segs = glob.replace(/\\/g, '/').replace(/^\.\//, '').split('/')
  const dirs: string[] = []
  for (const [i, s] of segs.entries()) {
    if (!s || /[*?[{]/.test(s)) break
    // 最后一段是文件名（带扩展名）时不算目录
    if (i === segs.length - 1 && s.includes('.')) break
    dirs.push(s)
    if (dirs.length === 2) break
  }
  return dirs.length === 2 ? dirs.join('/') : ''
}

/** 一条教训归哪个主题：先看第一个标签，再看第一条路径的目录，再看第一条命令；都没有的不进技能组 */
export function lessonTopic(
  l: Pick<ProjectLesson, 'tags' | 'paths' | 'triggers'>,
): { key: string; label: string } | null {
  if (l.tags.length) return { key: `tag:${l.tags[0]}`, label: `#${l.tags[0]}` }
  for (const p of l.paths) {
    const dir = pathTopic(p)
    if (dir) return { key: `path:${dir}`, label: dir }
  }
  const cmd = l.triggers.commands[0]?.trim().split(/\s+/).slice(0, 2).join(' ')
  return cmd ? { key: `cmd:${cmd}`, label: cmd } : null
}

/**
 * 按去处分组。suggestions 是 lifecycle 算出的升降级建议（停用那一类直接用它的理由）。
 * agentsRules 是 AGENTS.md 那一段现在的条数：满了就不再建议往里加
 */
export function destinations(
  lessons: ProjectLesson[],
  hits: KnowledgeHits,
  suggestions: LessonSuggestion[] = [],
  agentsRules = 0,
): DestinationGroup[] {
  const R = DESTINATION_RULES
  const used = new Set<string>()
  const out: DestinationGroup[] = []
  const pool = live(lessons)

  const hooks = pool.filter((l) => hitOf(hits, l.id).violated >= R.hookViolated && lessonPrefixes(l).length)
  hooks.forEach((l) => used.add(l.id))
  if (hooks.length)
    out.push({
      kind: 'hook',
      key: 'hook',
      label: '',
      lessonIds: hooks.map((l) => l.id),
      why: t('推了还犯 {n} 次以上，错的做法是一条命令，能在跑之前直接拦下', { n: R.hookViolated }),
    })

  const stale = suggestions.filter((s) => s.action === 'stale' && !used.has(s.id) && pool.some((l) => l.id === s.id))
  stale.forEach((s) => used.add(s.id))
  if (stale.length)
    out.push({ kind: 'stale', key: 'stale', label: '', lessonIds: stale.map((s) => s.id), why: stale[0].why })

  // 技能：按主题聚，条数和推送次数都够才建议；组大的在前
  const topics = new Map<string, { label: string; ls: ProjectLesson[] }>()
  for (const l of pool) {
    if (used.has(l.id)) continue
    const tp = lessonTopic(l)
    if (!tp) continue
    const g = topics.get(tp.key) ?? { label: tp.label, ls: [] }
    g.ls.push(l)
    topics.set(tp.key, g)
  }
  const skills = [...topics]
    .map(([key, g]) => ({ key, ...g, pushes: g.ls.reduce((n, l) => n + hitOf(hits, l.id).count, 0) }))
    .filter((g) => g.ls.length >= R.skillMin && g.pushes >= R.skillPushes)
    .sort((a, b) => b.ls.length - a.ls.length || b.pushes - a.pushes)
  for (const g of skills) {
    g.ls.forEach((l) => used.add(l.id))
    out.push({
      kind: 'skill',
      key: g.key,
      label: g.label,
      lessonIds: g.ls.map((l) => l.id),
      why: t('{n} 条管同一块（{label}），合计推过 {p} 次：打包成技能，用到时一次给全', {
        n: g.ls.length,
        label: g.label,
        p: g.pushes,
      }),
    })
  }

  // AGENTS.md：只收必要的——没有文件、命令可挂（所有改动都适用），而且确实常帮上的
  if (agentsRules < R.agentsMaxRules) {
    const agents = pool.filter((l) => {
      if (used.has(l.id) || l.paths.length || l.triggers.commands.length) return false
      const h = hitOf(hits, l.id)
      return l.status === 'pinned' || (h.taskIds.length >= R.agentsConvs && h.helped >= R.agentsHelped)
    })
    if (agents.length)
      out.push({
        kind: 'agents',
        key: 'agents',
        label: '',
        lessonIds: agents.slice(0, R.agentsMaxRules - agentsRules).map((l) => l.id),
        why: t('所有改动都适用、在 {n} 个以上对话里帮上过，凑不成技能：写进项目 AGENTS.md 常驻', {
          n: R.agentsConvs,
        }),
      })
  }
  return out
}

/** 已沉淀的教训和沉淀后又犯的次数：又犯的排前面 */
export function settledLessons(lessons: ProjectLesson[], hits: KnowledgeHits): SettledLesson[] {
  return lessons
    .filter((l) => l.status === 'promoted' && l.promotedTo)
    .map((l) => ({
      id: l.id,
      title: l.title,
      to: l.promotedTo!,
      regressed: Math.max(0, hitOf(hits, l.id).violated - l.promotedTo!.violated),
    }))
    .sort((a, b) => b.regressed - a.regressed || (b.to.at > a.to.at ? 1 : -1))
}

/** 标成已沉淀：记下沉淀到哪、那一刻的「推了还犯」次数 */
export function promoteLessons(
  lessons: ProjectLesson[],
  ids: string[],
  to: Omit<LessonPromotion, 'violated'>,
  hits: KnowledgeHits,
): ProjectLesson[] {
  const set = new Set(ids)
  return lessons.map((l) =>
    set.has(l.id)
      ? { ...l, status: 'promoted' as const, promotedTo: { ...to, violated: hitOf(hits, l.id).violated } }
      : l,
  )
}

/** 恢复单条推送：状态回到生效，去掉沉淀记录（技能、AGENTS.md 里的文字不动，用户自己决定删不删） */
export function restoreLesson(lessons: ProjectLesson[], id: string): ProjectLesson[] {
  return lessons.map((l) => (l.id === id ? { ...l, status: 'active' as const, promotedTo: undefined } : l))
}
