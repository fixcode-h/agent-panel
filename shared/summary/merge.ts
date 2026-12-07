/**
 * 工作总结里「同一个需求整合到一起」（用户 2026-12-07，ADR 0101）：
 * 一周里几天都在做同一个需求、几份日报里都写了它时，合成一条，进展按天挂在下面，不按天拆开重复写。
 *
 * 认「同一件事」按顺序看：同类且同 topic → 同类且同单子 → 同类且标题去掉标点空白后相同。
 * topic 和标题只在同一个项目里比：两个项目碰巧同名的事是两件事；单子号全局唯一，跨项目也算同一件。
 * 合成一条时标题、思路、状态取最晚的那条；各点去重后拼起来；代码按「文件 + 去空白后的内容」去重；
 * 原条目记进 mergedFrom，界面上能拆开还原。纯逻辑，提炼完、确认生成时各跑一次
 */
import type { SummaryCode } from './code.ts'
import { splitPoints } from './code.ts'
import type { SummaryEntry, SummaryEntryPart, SummaryProgress } from './index.ts'

/** 比较用的字：去掉空白、标点，转小写 */
const norm = (s: string) => s.replace(/[\s\p{P}\p{S}]+/gu, '').toLowerCase()

/** 一条的几个「身份」：任一个和别的条目一样就是同一件事 */
function keys(x: SummaryEntry) {
  const out: string[] = []
  const scope = `${x.kind}:${norm(x.project)}`
  if (x.topic.trim()) out.push(`${scope}:t:${norm(x.topic)}`)
  if (x.link.trim()) out.push(`${x.kind}:l:${x.link.trim().toLowerCase()}`)
  if (norm(x.title)) out.push(`${scope}:n:${norm(x.title)}`)
  return out
}

/** 条目最晚做到哪天：按进展的最后一天排，没有进展的算最早 */
const lastDay = (x: SummaryEntry) => x.progress.reduce((d, p) => (p.day > d ? p.day : d), '')

/** 几组「每行一点」合成一组：按规范化后的字去重，保持先后 */
function joinPoints(list: string[]) {
  const seen = new Set<string>()
  const out: string[] = []
  for (const p of list.flatMap(splitPoints)) {
    const k = norm(p)
    if (!k || seen.has(k)) continue
    seen.add(k)
    out.push(p)
  }
  return out.join('\n')
}

function joinCode(list: SummaryCode[][]) {
  const seen = new Set<string>()
  return list.flat().filter((c) => {
    const k = `${c.file}\n${c.text.replace(/\s+/g, '')}`
    if (seen.has(k)) return false
    seen.add(k)
    return true
  })
}

function joinProgress(list: SummaryProgress[][]) {
  const seen = new Set<string>()
  return list
    .flat()
    .filter((p) => {
      const k = `${p.day}\n${norm(p.text)}`
      if (seen.has(k)) return false
      seen.add(k)
      return true
    })
    .sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : 0))
}

/** 原条目（不带 mergedFrom）：合过的再合时展开成它原来的几条，只嵌一层 */
const parts = (x: SummaryEntry): SummaryEntryPart[] =>
  x.mergedFrom.length ? x.mergedFrom : [(({ mergedFrom: _, ...rest }) => rest)(x)]

/** 最晚那条里非空的值，没有就往前找 */
function latest<K extends keyof SummaryEntry>(byTime: SummaryEntry[], key: K): SummaryEntry[K] {
  for (let i = byTime.length - 1; i >= 0; i--) {
    const v = byTime[i][key]
    if (typeof v !== 'string' || v.trim()) return v
  }
  return byTime[0][key]
}

/**
 * 把几条合成一条（手动合并也走这里）：id 用排在最前的那条，顺序不变；只有一条时原样返回。
 * 调用方保证同类（需求和问题不混合）
 */
export function mergeGroup(list: SummaryEntry[]): SummaryEntry {
  if (list.length <= 1) return list[0]
  // 稳定排序：同一天的保持原来的先后
  const byTime = list
    .map((x, i) => ({ x, i }))
    .sort((a, b) => (lastDay(a.x) < lastDay(b.x) ? -1 : lastDay(a.x) > lastDay(b.x) ? 1 : a.i - b.i))
    .map((e) => e.x)
  const pts = (k: 'content' | 'cause' | 'fix' | 'symptom' | 'impact' | 'remaining' | 'help') =>
    joinPoints(byTime.map((x) => x[k]))
  return {
    ...list[0],
    title: latest(byTime, 'title'),
    topic: latest(byTime, 'topic'),
    approach: latest(byTime, 'approach'),
    status: latest(byTime, 'status'),
    link: list.find((x) => x.link.trim())?.link ?? '',
    project: list.find((x) => x.project.trim())?.project ?? '',
    content: pts('content'),
    symptom: pts('symptom'),
    cause: pts('cause'),
    fix: pts('fix'),
    // 验证是一句结论：以最后一次为准，不把每天的验证都堆上
    verify: latest(byTime, 'verify'),
    impact: pts('impact'),
    remaining: pts('remaining'),
    help: pts('help'),
    code: joinCode(byTime.map((x) => x.code)),
    progress: joinProgress(byTime.map((x) => x.progress)),
    mergedFrom: list.flatMap(parts),
  }
}

/**
 * 把同一件事的几条合成一条：顺序按每组第一条出现的位置。
 * 用并查集：A 和 B 同 topic、B 和 C 同单子时，A、B、C 是一组
 */
export function mergeEntries(items: SummaryEntry[]): SummaryEntry[] {
  const parent = items.map((_, i) => i)
  const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i])))
  const owner = new Map<string, number>()
  items.forEach((x, i) => {
    for (const k of keys(x)) {
      const j = owner.get(k)
      if (j === undefined) owner.set(k, i)
      else parent[find(i)] = find(j)
    }
  })
  const groups = new Map<number, SummaryEntry[]>()
  items.forEach((x, i) => {
    const r = find(i)
    groups.set(r, [...(groups.get(r) ?? []), x])
  })
  // Map 按第一次 set 的顺序遍历：组的位置就是它最早那条的位置
  return [...groups.values()].map(mergeGroup)
}

/** 拆开一条合并过的条目，还原成原来的几条；没合并过的原样返回 */
export function splitEntry(x: SummaryEntry): SummaryEntry[] {
  return x.mergedFrom.length ? x.mergedFrom.map((p) => ({ ...p, mergedFrom: [] })) : [x]
}

/** 合并后少了几条：提炼结果上显示「自动合成 N 条」用 */
export const mergedCount = (items: SummaryEntry[]) =>
  items.reduce((n, x) => n + Math.max(0, x.mergedFrom.length - 1), 0)
