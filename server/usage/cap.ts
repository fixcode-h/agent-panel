/**
 * 全局花费上限的执行（规则和文案在 shared/spend/cap.ts，设计稿 4 期）。
 *
 * 记了一笔走供应商的、改了上限 / 币种 / 汇率之后核一次：过了八成提醒一次，到了就把正在走供应商的都停下；
 * 之后新开的一轮、节点、小活在开始前由 spendBlocked 拦下。只管走供应商的，用账号登录跑的不算也不拦。
 */
import path from 'node:path'
import { z } from 'zod'
import { t } from '../../shared/i18n.ts'
import { formatMoney } from '../../shared/pricing.ts'
import { spendOverText, spendState, type SpendState } from '../../shared/spend/cap.ts'
import { ledgerDay, ledgerMonth, periodRows } from '../../shared/spend/ledger.ts'
import type { SpendSettings } from '../../shared/spend/settings.ts'
import { resourceChanged } from '../page-events.ts'
import { getSettings } from '../settings.ts'
import { onReset, readJson, writeJsonAtomic } from '../store.ts'
import { log } from '../log.ts'
import { daysBetween, USAGE_DIR } from './book.ts'

/** 提醒到哪一级了，按这一期记：记在账本旁边，重启后不再说一遍 */
const Told = z.object({ period: z.string().default(''), level: z.enum(['ok', 'warn', 'over']).default('ok') })
type Told = z.infer<typeof Told>
const TOLD_FILE = path.join(USAGE_DIR, 'told.json')
const RANK = { ok: 0, warn: 1, over: 2 } // 模块状态：常量，加载后不改

let told: Told | undefined // 模块状态：配置副本，第一次核对时读、变了写回
let reading: Promise<Told> | undefined // 模块状态：缓存，几笔同时来时只读一次，不然后读完的会把刚记下的盖回去
onReset(() => {
  told = undefined
  reading = undefined
})
const readTold = async () => Told.catch({ period: '', level: 'ok' }).parse((await readJson(TOLD_FILE)) ?? {})
const overHandlers = new Set<(text: string) => void>() // 模块状态：接线，启动时登记

/** 现在是哪一期：按天是 2026-12-24，按月是 2026-12 */
const periodId = (s: SpendSettings, now: Date) => (s.period === 'day' ? ledgerDay(now) : ledgerMonth(ledgerDay(now)))

async function measure(s: SpendSettings, now: Date): Promise<SpendState> {
  const from = s.period === 'day' ? now : new Date(now.getFullYear(), now.getMonth(), 1)
  return spendState(s, periodRows(await daysBetween(from, now), s.period, now))
}

/** 这一期走供应商花到哪了；没设上限也算（用量页顶上要显示） */
export async function currentSpend(now = new Date()): Promise<SpendState> {
  return measure((await getSettings()).spend, now)
}

/**
 * 走供应商（api 非空）而且到全局上限了 → 说给用户的话；否则空串。
 * 设了上限、账本却读不出来时也不放行：用户设上限就是怕多花，核不了还接着花不如先停下问一声
 */
export async function spendBlocked(api: string): Promise<string> {
  if (!api) return ''
  const { spend } = await getSettings()
  if (!(spend.cap > 0)) return ''
  try {
    const s = await measure(spend, new Date())
    return s.level === 'over' ? spendOverText(spend, s.spent) : ''
  } catch (e) {
    return t(
      '花费账本读不出来，没法核对全局上限 {cap}，先不跑：{error}。重试一次，或在「设置 → 用量统计」里把上限清空',
      {
        cap: formatMoney(spend.cap, spend.currency),
        error: (e as Error).message,
      },
    )
  }
}

/** 到全局上限时要做的事（停下正在走供应商的）：服务启动时登记。到了上限还在花的，每一笔都会再叫一次 */
export function onSpendOver(fn: (text: string) => void): void {
  overHandlers.add(fn)
}

/** 核一次；记了账、改了设置之后调。出错只记日志：开跑前的 spendBlocked 会再核 */
export async function checkSpend(now = new Date()): Promise<void> {
  try {
    const { spend } = await getSettings()
    const saved = await (reading ??= readTold())
    told ??= saved
    const s = await measure(spend, now)
    const before = told?.level
    note(spend, s, now)
    if (s.level !== 'over') return
    if (before !== 'over') log.warn('usage', '到了全局花费上限，停下走供应商的', { spent: s.spent, cap: spend.cap })
    for (const fn of overHandlers) fn(spendOverText(spend, s.spent))
  } catch (e) {
    log.warn('usage', `核对全局花费上限失败：${(e as Error).message}`)
  }
}

/**
 * 记下提醒到哪一级，变了就通知页面。升级时带上级别（keys），页面据此弹一次；回落（调高了上限、换了一期）不带，
 * 只让页面重取。读和改之间没有 await：同时来的几笔不会各提醒一次
 */
function note(spend: SpendSettings, s: SpendState, now: Date) {
  const period = periodId(spend, now)
  const from = told?.period === period ? told.level : 'ok'
  const stale = told?.period !== period && told?.level !== 'ok'
  if (s.level === from && !stale) return
  told = { period, level: s.level }
  void writeJsonAtomic(TOLD_FILE, told).catch((e) =>
    log.warn('usage', `没记下提醒过全局上限，重启后可能再提醒一次：${(e as Error).message}`),
  )
  resourceChanged('spend', RANK[s.level] > RANK[from] ? [s.level] : undefined)
}
