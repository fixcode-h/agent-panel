import { ymd } from '@shared/datetime'
import { t } from '@shared/i18n'
import type { HistoryItem, HistoryScan, HistoryView } from '@shared/knowledge/history/types'
import { lessonOf, watchedCommands } from '@shared/knowledge/history/lesson'
import { unseenAtStart } from '@shared/lessons'
import { formatMoney } from '@shared/pricing'
import type { ProjectLesson } from '@shared/schema'
import type { Currency } from '@shared/spend/line'

/** 花了 / 要花多少；没有单价时是空串 */
export const moneyText = (m: HistoryView['cost'] | undefined) =>
  (Object.entries(m ?? {}) as [Currency, number][]).map(([c, n]) => formatMoney(n, c)).join(' + ')

/** 这一次用谁、大约花多少 */
export function payText(v: HistoryView, mode: HistoryScan['mode']): string {
  const money = moneyText(v.estimate[mode])
  if (money) return t('用 {by}，大约花 {money}。', { by: v.by, money })
  return v.account ? t('用 {by} 登录的账号，算在它的额度里。', { by: v.by }) : t('用 {by}。', { by: v.by })
}

/** 说这句话的日子：今年的只写月日 */
export function dayText(at: string) {
  const d = ymd(new Date(at))
  return d.startsWith(String(new Date().getFullYear())) ? d.slice(5) : d
}

const list = (xs: string[], n: number) =>
  xs.slice(0, n).join('、') + (xs.length > n ? t(' 等 {n} 个', { n: xs.length }) : '')

/** 记下以后什么时候提醒 Agent：用户按它判断范围写得对不对 */
export function whenText(i: HistoryItem): string {
  if (i.kind === 'fact') return i.keywords.length ? t('查「{list}」时给', { list: list(i.keywords, 3) }) : t('查到时给')
  const commands = watchedCommands(i.commands)
  const when = [
    i.paths.length ? t('改 {list} 时提醒', { list: list(i.paths, 2) }) : '',
    commands.length ? t('跑 {list} 前提醒', { list: list(commands, 2) }) : '',
  ].filter(Boolean)
  // 没写文件和命令的，执行中没有东西能触发它：新对话开头给一次（shared/lessons.ts 的 alwaysApplies）
  if (!when.length) return t('每个新对话开头提醒')
  return when.join(t('，')) + (i.kind === 'place' ? t('，只管这一处') : '')
}

/** 说过次数多的在前，一样多的最近说的在前：用户多半只看前几条，先看最值得记的 */
export const inOrder = (items: HistoryItem[]): HistoryItem[] =>
  [...items].sort((a, b) => b.quotes.length - a.quotes.length || (a.quotes.at(-1)!.at < b.quotes.at(-1)!.at ? 1 : -1))

/** 默认勾哪些：说法没有打架、文件还在、范围核对上了的都勾上，用户只去掉不要的 */
const startsPicked = (i: HistoryItem) => !i.opposite && !i.against && !i.gone && !i.lost

/** 一段里先列几条，其余点「还有 N 处」再展开；只多一条时直接列出来，不为一条多点一下 */
const FIRST = 4
/** 折着没列出来的那几条 */
export const foldedOf = (items: HistoryItem[], all: boolean): HistoryItem[] =>
  all || items.length <= FIRST + 1 ? [] : items.slice(FIRST)

/** 能勾的两组、勾上了哪些。touched 是用户自己点过的，没点过的按默认 */
export function toPick(items: HistoryItem[], touched: Record<string, boolean>, now: ProjectLesson[]) {
  const isPicked = (i: HistoryItem) => touched[i.id] ?? startsPicked(i)
  const fresh = inOrder(items).filter((i) => i.state === 'new')
  const lessons = fresh.filter((i) => i.kind === 'rule' || i.kind === 'place')
  const facts = fresh.filter((i) => i.kind === 'fact')
  const picked = [...lessons, ...facts].filter(isPicked)
  // 哪儿都要照做的太多时，后面的在新对话开头连标题都放不下：记之前就说，不让用户以为记了就有用
  const added = lessons.filter(isPicked).flatMap((i) => lessonOf(i).l ?? [])
  const unseen = unseenAtStart([...now, ...added]).filter((l) => added.includes(l)).length
  return { isPicked, lessons, facts, picked, unseen }
}

/** 能记下来的（含已经记下、说记错了的）里留下了几成：低于七成说明找得不准 */
export function keptRate(items: HistoryItem[]) {
  const can = items.filter((i) => i.kind === 'rule' || i.kind === 'place' || i.kind === 'fact')
  const kept = can.filter((i) => i.state === 'recorded').length
  return { kept, percent: can.length ? Math.round((kept / can.length) * 100) : 0 }
}
