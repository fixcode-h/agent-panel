/**
 * 一次用量算多少钱：全面板只有这一处定「按哪份单价」（设计稿 4 期，三套价格合成一套）。
 *
 * 顺序：
 * 1. 用户在模型目录里填的单价——填了就是要按它算（中转、折扣价只有用户知道）
 * 2. CLI 自己报的费用——只信 Anthropic 自家模型，和「账号登录 + 目录里没有的模型」。Claude Code 接别家模型时报的是按
 *    Claude 单价算的，Pi 接面板的 API 时单价登记成 0，都不能用
 * 3. 面板带的官方价（shared/pricing.ts，每条都有来源和抓取日期，带峰谷）
 * 4. 都没有：算不出来，price 留空、金额 0，界面要写「没有单价」，不能当成不花钱
 *
 * 金额记原币种，不在这里折算（./money.ts）
 */
import { costAt, pricingModel } from '../pricing.ts'
import { inPeak, type TokenTotals } from '../usage.ts'
import type { ModelCatalogEntry } from '../models/catalog.ts'
import type { Currency, SpendPrice } from './line.ts'

/** 目录里的这条记录：只看厂商、模型 id 和用户填的单价 */
export type PricedEntry = Pick<ModelCatalogEntry, 'vendor' | 'id' | 'price'>

export interface PriceSource {
  /** 模型目录里认出来的那条（modelLimitsFor / apiModelInfo 的 entry）；目录里没有就不传 */
  entry?: PricedEntry
  /** 走的是供应商（true）还是账号登录（false） */
  viaApi: boolean
  /** 这个 CLI 会不会自己报费用（CLI 定义的 cost）；面板直连接口时是 false */
  reports: boolean
}

/** 按哪份单价：设置页、对话里说「按什么算的」「没有单价」都用它，不用真有一笔用量 */
export function priceSource({ entry, viaApi, reports }: PriceSource): SpendPrice {
  if (entry?.price) return 'user'
  const own = entry ? entry.vendor.toLowerCase() === 'anthropic' : !viaApi
  if (reports && own) return 'cli'
  return entry && pricingModel(entry.id) ? 'builtin' : ''
}

/**
 * 算一笔。reportedUsd 是 CLI 这一笔报的费用（增量，美元）；at 是用量产生的时刻，峰谷按它定。
 * 说好按 CLI 报的算、这一笔却没报（有的事件不带费用）时金额是 0，来源仍是 cli：后面的事件会补上累计差额
 */
export function priceUsage(
  tokens: TokenTotals,
  o: PriceSource & { reportedUsd?: number; at: Date | string },
): { cost: number; currency: Currency; price: SpendPrice } {
  const price = priceSource(o)
  if (price === 'user') {
    const p = o.entry!.price!
    // 缓存价没填（0）时按输入价算：宁可略高，也不把命中的部分当成不要钱
    const cost = costAt(tokens, {
      inputMiss: p.input,
      output: p.output,
      cacheHit: p.cacheRead || p.input,
      cacheWrite: p.cacheWrite || p.input,
    })
    return { cost, currency: p.currency ?? 'USD', price }
  }
  if (price === 'cli') return { cost: Math.max(0, o.reportedUsd ?? 0), currency: 'USD', price }
  if (price === 'builtin') {
    const m = pricingModel(o.entry!.id)!
    const cheap = m.offPeakPrices && !inPeak(o.at, m.window)
    return { cost: costAt(tokens, cheap ? m.offPeakPrices! : m.prices), currency: m.currency, price }
  }
  return { cost: 0, currency: 'USD', price }
}
