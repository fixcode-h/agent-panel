/**
 * 提炼页待确认条目的整理（ADR 0101）：手动合并、拆开、就地改字。纯函数，页面（SummaryPage）拿结果存进页面状态。
 * 勾选跟着条目走：合并时两条有一条勾着就勾着，拆开时原来勾着的拆出来都勾上
 */
import type { SummaryEntry } from '@shared/summary'
import { mergeGroup, splitEntry } from '@shared/summary/merge'

export interface EntryState {
  items: SummaryEntry[]
  adopted: string[]
}

/** 把 src 合进 target：合出来的用 target 的 id、在 target 的位置 */
export function mergeInto(s: EntryState, targetId: string, srcId: string): EntryState {
  const target = s.items.find((x) => x.id === targetId)
  const src = s.items.find((x) => x.id === srcId)
  if (!target || !src || targetId === srcId) return s
  // 手动合并是「把这条并进那条」：标题、主题留 target 的，其余（做法、代码、进展）照合并规则拼
  const merged = { ...mergeGroup([target, src]), title: target.title, topic: target.topic || src.topic }
  const on = s.adopted.includes(targetId) || s.adopted.includes(srcId)
  return {
    items: s.items.filter((x) => x.id !== srcId).map((x) => (x.id === targetId ? merged : x)),
    adopted: [...s.adopted.filter((id) => id !== srcId && id !== targetId), ...(on ? [targetId] : [])],
  }
}

/** 拆开合并过的一条：还原成原来几条，放在原位置 */
export function splitIn(s: EntryState, id: string): EntryState {
  const x = s.items.find((e) => e.id === id)
  if (!x?.mergedFrom.length) return s
  const parts = splitEntry(x)
  const on = s.adopted.includes(id)
  return {
    items: s.items.flatMap((e) => (e.id === id ? parts : [e])),
    adopted: [...s.adopted.filter((a) => a !== id), ...(on ? parts.map((p) => p.id) : [])],
  }
}

/** 改一条的字（标题、思路、做法……、要不要哪段代码） */
export const editIn = (s: EntryState, id: string, patch: Partial<SummaryEntry>): EntryState => ({
  ...s,
  items: s.items.map((x) => (x.id === id ? { ...x, ...patch } : x)),
})
