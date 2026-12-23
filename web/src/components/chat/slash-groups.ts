import type { SlashAction } from './SlashMenu'
import { builtinCommands } from '@shared/commands'

/**
 * 「/」菜单里有哪些行、怎么分组（只算数据，画在 SlashMenu.tsx）。
 *
 * 内置命令有 26 条，其中 18 条只是一段提示词，全列出来要翻好几屏才看到自己的命令和 Skill。所以分两组：
 * - 常用：会用到面板功能的（shared/commands.ts 里标了 panel 的），加上近 30 天在这台机器上发过的，最多 6 条；
 * - 更多：其余的，收成一行，选中它才展开。
 * 只影响刚打出「/」、还没写字的时候：一开始打字就在全部命令里找，不分常用和更多；直接打全名发出去也照样能用。
 */
export interface SlashItem {
  name: string
  description: string
  group: 'builtin' | 'command' | 'skill' | 'tool' | 'rest' | 'more'
  hint?: string
  source?: string
  action?: SlashAction
  /** 内置命令：会用到面板功能，一直放在「常用」 */
  panel?: boolean
}

/** 命令名 → 最后一次发出去的时间 */
export type SlashUsed = Record<string, number>

const RECENT_DAYS = 30
const RECENT_MAX = 6

/** 近期用过的命令名：30 天内发过的，最近的 6 条 */
export function recentNames(used: SlashUsed, now: number): Set<string> {
  return new Set(
    Object.entries(used)
      .filter(([, at]) => now - at < RECENT_DAYS * 86_400_000)
      .sort((a, b) => b[1] - a[1])
      .slice(0, RECENT_MAX)
      .map(([name]) => name),
  )
}

/** 发出去的这句话是不是以内置命令开头：是就记一次。只记内置的——自定义命令和 Skill 本来就全列着 */
export function noteUsed(used: SlashUsed, text: string, now: number): SlashUsed | undefined {
  const name = /^\/([^\s/]+)(?=\s|$)/.exec(text.trim())?.[1]
  const cmd = name && builtinCommands().find((x) => x.name === name)
  // 标了 panel 的一直在「常用」，不用占近期的名额
  if (!cmd || cmd.panel) return undefined
  // 顺手丢掉过期的，不会越攒越多
  const live = Object.entries(used).filter(([, at]) => now - at < RECENT_DAYS * 86_400_000)
  return { ...Object.fromEntries(live), [cmd.name]: now }
}

/** 各组从上到下的顺序 */
const ORDER: SlashItem['group'][] = ['builtin', 'rest', 'more', 'command', 'skill', 'tool']

/** 同一组的行挪到一起（组里保持原来的顺序）：菜单按组画，行的顺序断开的话按 ↓ 会跨组来回跳。lead 对上的那几组排在前面 */
function inGroups(rows: SlashItem[], lead: (x: SlashItem) => boolean = () => false): SlashItem[] {
  const list = ORDER.map((g) => rows.filter((x) => x.group === g))
  return [...list.filter((l) => l.some(lead)), ...list.filter((l) => !l.some(lead))].flat()
}

/** 菜单里能用 ↑↓ 选的行，顺序就是显示的顺序，同一组的都挨着；group 是 more 的那一行是「更多」的展开按钮 */
export function slashRows(o: {
  builtin: SlashItem[]
  others: SlashItem[]
  /** 「/」后面已经打的字（小写） */
  kw: string
  recent: Set<string>
  /** 「更多」展开着 */
  expanded: boolean
}): SlashItem[] {
  if (o.kw) {
    const starts = (x: SlashItem) => x.name.toLowerCase().startsWith(o.kw)
    const hit = [...o.builtin, ...o.others].filter((x) => x.name.toLowerCase().includes(o.kw))
    // 名字开头就对上的排在前面，同组的保持原来的顺序
    hit.sort((a, b) => Number(!starts(a)) - Number(!starts(b)))
    return inGroups(hit, starts).slice(0, 80)
  }
  const common = o.builtin.filter((x) => x.panel || o.recent.has(x.name))
  const rest = o.builtin.filter((x) => !common.includes(x)).map((x): SlashItem => ({ ...x, group: 'rest' }))
  const more: SlashItem[] = !rest.length
    ? []
    : o.expanded
      ? rest
      : [{ name: '', hint: String(rest.length), description: rest.map((x) => `/${x.name}`).join(' '), group: 'more' }]
  return [...common, ...more, ...inGroups(o.others)].slice(0, 80)
}
