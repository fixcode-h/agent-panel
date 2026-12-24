/**
 * 两种币怎么合到一起：每笔都记原币种，只在要合计、要和上限比的时候按设置里的固定汇率折一次。
 * 老字段（Task.usage.costUsd、项目 / 对话 / 工作流的费用上限）一直是美元，记账时折好再加进去，它们不用改
 */
import type { Currency } from './line.ts'

export type Money = Partial<Record<Currency, number>>

/** 一个币种换成另一个 */
export function convert(amount: number, from: Currency, to: Currency, usdCny: number) {
  if (from === to) return amount
  return from === 'USD' ? amount * usdCny : amount / usdCny
}

/** 几种币折成一种的合计 */
export const moneyIn = (m: Money | undefined, to: Currency, usdCny: number) =>
  (Object.entries(m ?? {}) as [Currency, number][]).reduce((n, [c, v]) => n + convert(v, c, to, usdCny), 0)

/** 按币种分别累加；返回新对象 */
export const addMoney = (m: Money | undefined, amount: number, currency: Currency): Money =>
  amount ? { ...m, [currency]: (m?.[currency] ?? 0) + amount } : { ...m }

/** 一组记录按币种的合计 */
export const moneyOf = (lines: readonly { cost: number; currency: Currency }[] | undefined): Money =>
  (lines ?? []).reduce<Money>((m, x) => addMoney(m, x.cost, x.currency), {})
