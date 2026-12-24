/**
 * 全局花费上限：现在花到哪了、还让不让接着花（设计稿 4 期）。
 *
 * 只算走供应商（按量付费）的：用 CLI 登录着的账号跑是订阅，CLI 报的金额是折算出来的，不是真的扣钱，算进去会误拦。
 * 没有单价的用量算不出钱，也就拦不住：单独报出有多少 token，由界面说明白
 */
import { t } from '../i18n.ts'
import { formatMoney } from '../pricing.ts'
import { moneyIn, moneyOf } from './money.ts'
import { unpricedTokens, type SpendLine } from './line.ts'
import type { SpendSettings } from './settings.ts'

/** 用到上限的几成时提醒一次 */
export const SPEND_WARN = 0.8

export interface SpendState {
  /** 设了上限没有 */
  on: boolean
  /** 这一期花了多少（按设置里的币种） */
  spent: number
  /** 占上限几成（0–1，可能超过 1）；没设上限是 0 */
  ratio: number
  level: 'ok' | 'warn' | 'over'
  /** 走供应商、但没有单价的 token：没算进 spent */
  unpriced: number
}

export function spendState(settings: SpendSettings, rows: readonly SpendLine[]): SpendState {
  const paid = rows.filter((r) => r.api)
  const spent = moneyIn(moneyOf(paid), settings.currency, settings.usdCny)
  const on = settings.cap > 0
  const ratio = on ? spent / settings.cap : 0
  const level = !on || ratio < SPEND_WARN ? 'ok' : ratio < 1 ? 'warn' : 'over'
  return { on, spent, ratio, level, unpriced: unpricedTokens(paid) }
}

const amounts = (s: SpendSettings, spent: number) => ({
  spent: formatMoney(spent, s.currency),
  cap: formatMoney(s.cap, s.currency),
})

/** 到上限后不让跑时说的话：对话里、起一次性小活的地方都用这一句 */
export const spendOverText = (s: SpendSettings, spent: number) =>
  s.period === 'day'
    ? t(
        '今天走供应商花了 {spent}，到了全局上限 {cap}，先停下。要接着跑，在「设置 → 用量统计」里调高上限，或明天再来',
        amounts(s, spent),
      )
    : t(
        '这个月走供应商花了 {spent}，到了全局上限 {cap}，先停下。要接着跑，在「设置 → 用量统计」里调高上限',
        amounts(s, spent),
      )

/** 报错行里的原话是不是上面这句：说明和计划自己设的上限不是一回事，见 shared/alerts.ts */
export const isSpendOver = (detail: string) => /全局上限|global cap/i.test(detail)

/** 快到上限时提醒的话：一期只说一次 */
export const spendWarnText = (s: SpendSettings, spent: number) =>
  s.period === 'day'
    ? t('今天走供应商已经花了 {spent}，全局上限是 {cap}', amounts(s, spent))
    : t('这个月走供应商已经花了 {spent}，全局上限是 {cap}', amounts(s, spent))
