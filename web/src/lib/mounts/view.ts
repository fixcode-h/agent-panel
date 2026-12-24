/**
 * 「挂载到 Agent」的界面计算（不碰接口，单测直接测）：每一格能不能勾、一组是全勾还是勾了一部分、点一下以后先怎么显示。
 * 联动规则只有 shared/mounts/picks.ts 那一份，这里只把服务端给的「现在勾着哪些」换成它要的样子
 */
import type { PermRow } from '@shared/external/perms'
import { MOUNT_CATEGORIES, knownCategory, type MountCategory } from '@shared/mounts/categories'
import { skillItemId, type ItemBlocked, type MountItem } from '@shared/mounts/items'
import { EMPTY_PICKS, applyPicks, checkedIds, type AgentFacts, type AgentPicks } from '@shared/mounts/picks'
import {
  brokenProblems,
  type AgentBlocked,
  type MountAgentRow,
  type MountProblem,
  type MountProblemCode,
  type MountWriteView,
  type MountsState,
} from '@shared/mounts/schema'

export type CellBlocked = ItemBlocked | AgentBlocked

/**
 * 这个 Agent 上勾不了的条目和原因。技能要用的工具在它这里用不了时技能也算用不了（checkedIds 会把它去掉）：
 * 不标出来的话这一格怎么点都不亮，整组也永远到不了「全勾」
 */
export function blockedFor(items: readonly MountItem[], row: Pick<MountAgentRow, 'blocked'>): Map<string, CellBlocked> {
  const out = new Map<string, CellBlocked>()
  for (const it of items) {
    const why = it.blocked ?? row.blocked[it.id]
    if (why) out.set(it.id, why)
  }
  const ids = new Set(items.map((it) => it.id))
  for (const it of items)
    if (!out.has(it.id) && it.requires.some((r) => !ids.has(r) || out.has(r))) out.set(it.id, 'needs-group')
  return out
}

export const factsFor = (items: readonly MountItem[], row: Pick<MountAgentRow, 'blocked' | 'caps'>): AgentFacts => ({
  caps: row.caps,
  blocked: Object.fromEntries(blockedFor(items, row)),
})

/** 按分类排好，没有条目的分类不要；分类写错的照服务端的规矩归「我的」 */
export function groupsOf(items: readonly MountItem[]): { category: MountCategory; items: MountItem[] }[] {
  return MOUNT_CATEGORIES.map((category) => ({
    category,
    items: items.filter((it) => knownCategory(it.category) === category.id),
  })).filter((g) => g.items.length)
}

/** 服务端只给「现在勾着哪些」，不给用户明确选过什么：没勾的都当成关，联动算出来和服务端一样 */
const picksOf = (items: readonly MountItem[], row: MountAgentRow): AgentPicks => ({
  on: row.checked,
  off: items.filter((it) => !row.checked.includes(it.id)).map((it) => it.id),
  seen: [],
})

const withChecked = (state: MountsState, cli: string, checked: Iterable<string>): MountsState => ({
  ...state,
  agents: state.agents.map((a) => (a.cli === cli ? { ...a, checked: [...checked] } : a)),
})

/** 点了几格以后马上要显示的样子，和跟着变的条目名（服务端返回后以它为准） */
export function pickLocally(state: MountsState, cli: string, set: Readonly<Record<string, boolean>>) {
  const row = state.agents.find((a) => a.cli === cli)
  if (!row) return { state, alsoOn: [], alsoOff: [] }
  const facts = factsFor(state.items, row)
  const r = applyPicks(state.items, picksOf(state.items, row), facts, set)
  const names = (ids: string[]) => ids.map((id) => state.items.find((it) => it.id === id)?.name ?? id)
  return {
    state: withChecked(state, cli, checkedIds(state.items, r.picks, facts)),
    alsoOn: names(r.alsoOn),
    alsoOff: names(r.alsoOff),
  }
}

/** 推荐的那一套（没有明确选过任何东西时勾着的） */
export const recommendedFor = (items: readonly MountItem[], row: MountAgentRow) =>
  checkedIds(items, EMPTY_PICKS, factsFor(items, row))

/** 从 from 变回 to 要改哪几格：「恢复推荐」的撤销用 */
export function pickDiff(from: Iterable<string>, to: Iterable<string>): Record<string, boolean> {
  const [a, b] = [new Set(from), new Set(to)]
  const out: Record<string, boolean> = {}
  for (const id of a) if (!b.has(id)) out[id] = false
  for (const id of b) if (!a.has(id)) out[id] = true
  return out
}

/** 勾着几个技能、几组工具（用户自己的 MCP 服务也算一组）、几个钩子 */
export function countsOf(items: readonly MountItem[], row: MountAgentRow) {
  const on = new Set(row.checked)
  const n = (...kinds: MountItem['kind'][]) => items.filter((it) => on.has(it.id) && kinds.includes(it.kind)).length
  return { skills: n('skill'), tools: n('tool', 'mcp'), hooks: n('hook'), rules: n('rules') > 0 }
}

/**
 * 这一次改勾选以后，哪几份「以前单独装的」不见了：改之前没勾、装着一份，改完既没列成「装着」也没列成「挂载时会移走」，
 * 就是已经移进回收站了。改之前就勾着的不算：连着点几个时，那是前一次的事，已经说过
 */
export function movedCopies(
  before: Pick<MountAgentRow, 'copies' | 'checked'>,
  after: Pick<MountAgentRow, 'copies' | 'conflicts'>,
): string[] {
  const still = new Set([...(after.copies ?? []), ...after.conflicts.map((c) => c.skill)])
  return [...new Set(before.copies)].filter((n) => !still.has(n) && !before.checked.includes(skillItemId(n)))
}

/** 同一个文件里写了好几处的合到一起：文件名只写一遍 */
export function writesByFile(writes: readonly MountWriteView[]): { file: string; writes: MountWriteView[] }[] {
  const out = new Map<string, MountWriteView[]>()
  for (const w of writes) out.set(w.file, [...(out.get(w.file) ?? []), w])
  return [...out].map(([file, list]) => ({ file, writes: list }))
}

/** 好几个问题时胶囊上只写最要紧的一个：读不到的在前，还能用、只是和账上对不上的在后 */
const URGENT: MountProblemCode[] = ['unreadable', 'overridden', 'target', 'missing', 'changed', 'extra', 'untrusted']
export const worstProblem = (problems: readonly MountProblem[]): MountProblemCode | undefined =>
  URGENT.find((c) => problems.some((p) => p.code === c))

/** 用户手改过、或者不是这个面板写的那几处：动它之前要先问 */
export const touchedProblems = (row: Pick<MountAgentRow, 'problems'>) =>
  row.problems.filter((p) => p.code === 'changed' || p.code === 'extra')

/** 重写一遍有没有用：只有「约定被别的文件顶替」一种问题时，再写一遍还是读不到 */
export const canRewrite = (row: Pick<MountAgentRow, 'status' | 'problems'>) =>
  row.status === 'broken' && brokenProblems(row.problems).some((p) => p.code !== 'overridden')

/**
 * 「外面能做什么」只列用得上的：至少有一个挂着的 Agent 勾了用得到它的工具组。按属于谁分段，顺序照服务端给的。
 * 旧挂法只写了一段文字、没有工具，不算
 */
export function permGroups(
  rows: readonly PermRow[],
  agents: readonly Pick<MountAgentRow, 'native' | 'status' | 'checked'>[],
): { from: string; rows: PermRow[] }[] {
  const on = new Set(
    agents.flatMap((a) => (a.native && (a.status === 'mounted' || a.status === 'broken') ? a.checked : [])),
  )
  const out = new Map<string, PermRow[]>()
  for (const r of rows) if (r.items.some((id) => on.has(id))) out.set(r.from, [...(out.get(r.from) ?? []), r])
  return [...out].map(([from, list]) => ({ from, rows: list }))
}
