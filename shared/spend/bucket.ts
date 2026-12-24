/**
 * 用量页上一行、一格合计是多少钱（设计稿 4 期）：记下来的花费按设置的币种和汇率折到一起，
 * 4 期以前没记模型的老记录按「老记录按哪个模型估」那一项的官方价估；没有单价的不当成 0 元。
 */
import { t } from '../i18n.ts'
import { formatMoney, usageCost, type PricingModel } from '../pricing.ts'
import { formatTokens, type UsageBucket } from '../usage.ts'
import type { Currency } from './line.ts'
import { convert, moneyIn, type Money } from './money.ts'
import type { SpendSettings } from './settings.ts'

export interface BucketCost {
  /** 一共多少（按设置的币种）；全都没有单价时是 null，界面写「没有单价，算不出来」 */
  amount: number | null
  currency: Currency
  /** 里面有多少是给老记录估的 */
  guess: number
  /** 里面有多少是按官方价算的：经中转跑的，和中转的账单会不一样 */
  official: number
  /** 没有单价、没算进去的 token */
  unpriced: number
}

type Costed = Pick<UsageBucket, 'spent' | 'official' | 'unpriced' | 'old'>
type Rate = Pick<SpendSettings, 'currency' | 'usdCny'>

export function bucketCost(b: Costed, { currency, usdCny }: Rate, model: PricingModel | undefined): BucketCost {
  const [peak, off] = [b.old.peak, b.old.offPeak]
  const old = {
    inputTokens: peak.inputTokens + off.inputTokens,
    outputTokens: peak.outputTokens + off.outputTokens,
    cacheReadTokens: peak.cacheReadTokens + off.cacheReadTokens,
    cacheWriteTokens: peak.cacheWriteTokens + off.cacheWriteTokens,
  }
  const oldTokens = old.inputTokens + old.outputTokens
  const guessed = oldTokens ? usageCost(old, model, b.old) : 0
  const guess = guessed && model ? convert(guessed, model.currency, currency, usdCny) : 0
  const unpriced = b.unpriced + (guessed === null ? oldTokens : 0)
  const amount = moneyIn(b.spent, currency, usdCny) + guess
  return {
    amount: unpriced && !amount ? null : amount,
    currency,
    guess,
    official: moneyIn(b.official, currency, usdCny),
    unpriced,
  }
}

/** 单元格里写的：金额，或者「没有单价，算不出来」 */
export const costText = (c: BucketCost) =>
  c.amount === null ? t('没有单价，算不出来') : formatMoney(c.amount, c.currency)

/** 金额是怎么来的，一条一句：各币种多少、按什么折、哪些是估的、哪些没算进去 */
export function costNotes(c: BucketCost, spent: Money, usdCny: number, model: PricingModel | undefined): string[] {
  const out: string[] = []
  const parts = (Object.entries(spent) as [Currency, number][]).filter(([, n]) => n > 0)
  if (parts.some(([cur]) => cur !== c.currency))
    out.push(
      `${parts.map(([cur, n]) => formatMoney(n, cur)).join(' + ')}${t('（按 1 美元 = {rate} 元折算）', { rate: usdCny })}`,
    )
  if (c.official > 0)
    out.push(t('{cost} 按官方价估，经中转、有折扣的和实际账单会不一样', { cost: formatMoney(c.official, c.currency) }))
  if (c.guess > 0)
    out.push(
      t('含估算：{cost} 是没记模型的老记录，按 {model} 的官方价估', {
        cost: formatMoney(c.guess, c.currency),
        model: model?.label ?? '',
      }),
    )
  if (c.unpriced > 0) out.push(t('另有 {n} token 没有单价，没算进去', { n: formatTokens(c.unpriced) }))
  return out
}
