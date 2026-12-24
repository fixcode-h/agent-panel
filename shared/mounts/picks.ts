/**
 * 每个 Agent 勾了哪些（ADR 0113），存在 config/mount-picks.json。
 * 只存用户明确选过的开和关，没选过的跟着推荐走：以后新增的能力只在它属于推荐时才自动勾上，不会悄悄全挂。
 * 联动规则（勾技能带上工具、取消工具带掉技能）前后端用这同一份
 */
import { z } from 'zod'
import type { MountItem } from './items.ts'

export const AgentPicks = z.object({
  on: z.array(z.string()).default([]),
  off: z.array(z.string()).default([]),
  /** 看过的条目：挂着的时候新冒出来的在页面上标「新」 */
  seen: z.array(z.string()).default([]),
})
export type AgentPicks = z.infer<typeof AgentPicks>

export const MountPicks = z.object({
  agents: z.record(z.string(), AgentPicks).default({}),
  /** 用户把「我的」里的条目挪到了别的分类：条目 id → 分类 id */
  categoryOf: z.record(z.string(), z.string()).default({}),
})
export type MountPicks = z.infer<typeof MountPicks>

export const EMPTY_PICKS: AgentPicks = { on: [], off: [], seen: [] }

/** 这个 Agent 的情况：自带哪些能力、哪些条目在它这里用不了 */
export interface AgentFacts {
  /** CLI 定义的 builtinCaps */
  caps: readonly string[]
  /** 条目 id → 原因：例如它自己的配置里已经有同名的 */
  blocked?: Readonly<Record<string, unknown>>
}

const usable = (it: MountItem, facts: AgentFacts) => !it.blocked && !facts.blocked?.[it.id]

const byDefault = (it: MountItem, facts: AgentFacts) =>
  it.recommend && !(it.unlessNative && facts.caps.includes(it.unlessNative))

/** 现在勾着的条目 id：用不了的不算；要用的工具没勾上（或用不了）的技能也不算 */
export function checkedIds(items: readonly MountItem[], picks: AgentPicks, facts: AgentFacts): Set<string> {
  const on = new Set(picks.on)
  const off = new Set(picks.off)
  const want = new Set(
    items
      .filter((it) => usable(it, facts) && (on.has(it.id) || (!off.has(it.id) && byDefault(it, facts))))
      .map((it) => it.id),
  )
  // requires 只有一层（技能 → 工具组），一遍就够
  for (const it of items) if (want.has(it.id) && it.requires.some((r) => !want.has(r))) want.delete(it.id)
  return want
}

export interface PickResult {
  picks: AgentPicks
  /** 跟着勾上、跟着取消的条目 id（不含用户点的那几个），页面上说一声 */
  alsoOn: string[]
  alsoOff: string[]
}

/** 改几个条目的勾选，联动一起算好；用不了的条目忽略 */
export function applyPicks(
  items: readonly MountItem[],
  picks: AgentPicks,
  facts: AgentFacts,
  set: Readonly<Record<string, boolean>>,
): PickResult {
  const byId = new Map(items.map((it) => [it.id, it]))
  const before = checkedIds(items, picks, facts)
  const next = new Map<string, boolean>()
  for (const [id, v] of Object.entries(set)) {
    const it = byId.get(id)
    if (it && usable(it, facts)) next.set(id, v)
  }
  const alsoOn: string[] = []
  const alsoOff: string[] = []
  for (const [id, v] of [...next]) {
    if (v) {
      for (const need of byId.get(id)!.requires) {
        const tool = byId.get(need)
        if (!tool || !usable(tool, facts) || next.get(need) === true) continue
        next.set(need, true)
        if (!before.has(need)) alsoOn.push(need)
      }
    } else {
      for (const it of items) {
        if (!it.requires.includes(id) || next.get(it.id) !== undefined || !before.has(it.id)) continue
        next.set(it.id, false)
        alsoOff.push(it.id)
      }
    }
  }
  const on = new Set(picks.on)
  const off = new Set(picks.off)
  for (const [id, v] of next) {
    const [to, from] = v ? [on, off] : [off, on]
    to.add(id)
    from.delete(id)
  }
  return { picks: { ...picks, on: [...on].sort(), off: [...off].sort() }, alsoOn, alsoOff }
}

/** 恢复推荐：明确选过的都忘掉，看过的不忘 */
export const resetPicks = (picks: AgentPicks): AgentPicks => ({ ...picks, on: [], off: [] })

/** 一个分类这一列的样子：全勾、没勾、勾了一部分；一个能勾的都没有时为 undefined（灰掉） */
export function categoryState(
  items: readonly MountItem[],
  checked: ReadonlySet<string>,
  facts: AgentFacts,
): 'all' | 'none' | 'some' | undefined {
  const can = items.filter((it) => usable(it, facts))
  if (!can.length) return undefined
  const n = can.filter((it) => checked.has(it.id)).length
  return n === 0 ? 'none' : n === can.length ? 'all' : 'some'
}
