/**
 * 全局账本：每天一组按「供应商 / CLI / 模型 / 项目 / 哪种活」合并的用量（设计稿 4 期）。
 *
 * 为什么不从对话里现加：删掉的对话、没有项目的聊天、一次性小活（起标题这些没有对话）都花了钱，从对话里加会漏；
 * 而且每一笔都要和上限比，每次把全部对话加一遍太慢。账本按月一个文件（server/usage/ledger.ts），从升级那天开始记。
 * 对话自己的明细仍在 TaskTurn.spend，两边各记各的，互不回写
 */
import { z } from 'zod'
import { ymd } from '../datetime.ts'
import { SpendLine, addSpend, spendKey } from './line.ts'
import type { SpendPeriod } from './settings.ts'

/** 对话轮次以外花的：流程节点、预热、压缩。轮次的明细里没有它们，用量页从账本里取 */
export const OUTSIDE_JOB = 'outside'
/** 模型目录的联网查询（AI 补全、检查新模型）：要用 CLI 的联网工具，不在一次性小活那张表里 */
export const LOOKUP_JOB = 'lookup'

export const LedgerRow = SpendLine.extend({
  /** 一次性小活是哪种（shared/oneshot/jobs.ts 的 id），或 OUTSIDE_JOB、LOOKUP_JOB；空是对话的轮次里花的（TaskTurn.spend 也记了） */
  job: z.string().max(40).default(''),
  /** 算在哪个项目头上；空是没有项目 */
  project: z.string().max(60).default(''),
  /** 几次：对话按轮算，小活按请求算，轮次以外的按一次调用算 */
  runs: z.number().int().min(0).catch(0).default(0),
})
export type LedgerRow = z.infer<typeof LedgerRow>

/** 一个月一个文件：usage/ledger-2026-12.json。坏掉的一行丢掉，不让整个月读不出来 */
export const LedgerFile = z.object({
  version: z.literal(1).default(1),
  /** 本机时间的日期（2026-12-24）→ 这天的各行 */
  days: z.record(z.string().regex(/^\d{4}-\d{2}-\d{2}$/), z.array(LedgerRow.nullable().catch(null))).default({}),
})
export type LedgerDays = Record<string, LedgerRow[]>

/** 日期用本机时间：上限说的「今天」「这个月」是用户日历上的 */
export const ledgerDay = (at: Date) => ymd(at)
export const ledgerMonth = (day: string) => day.slice(0, 7)

/** 读出来的文件去掉坏行 */
export const ledgerDays = (file: z.infer<typeof LedgerFile>): LedgerDays =>
  Object.fromEntries(Object.entries(file.days).map(([d, rows]) => [d, rows.filter((r): r is LedgerRow => !!r)]))

const rowKey = (r: LedgerRow) => `${spendKey(r)}\n${r.job}\n${r.project}`

/** 记一笔；返回新的一天的行，不改传进来的 */
export function addLedger(rows: readonly LedgerRow[] | undefined, add: LedgerRow): LedgerRow[] {
  const list = rows ?? []
  const at = list.findIndex((r) => rowKey(r) === rowKey(add))
  if (at < 0) return [...list, add]
  const [sum] = addSpend([list[at]], add)
  return list.map((r, i) => (i === at ? { ...sum, runs: r.runs + add.runs } : r))
}

/** 上限这一期从哪天到哪天（都含）的行 */
export function periodRows(days: LedgerDays, period: SpendPeriod, now: Date): LedgerRow[] {
  const today = ledgerDay(now)
  if (period === 'day') return days[today] ?? []
  return Object.entries(days).flatMap(([d, rows]) => (ledgerMonth(d) === ledgerMonth(today) ? rows : []))
}
