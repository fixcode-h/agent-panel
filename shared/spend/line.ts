/**
 * 「谁花了多少」的一行：哪家供应商、哪个 CLI、哪个模型、多少 token、多少钱、按哪份单价算的（设计稿 4 期）。
 * 对话的每一轮（TaskTurn.spend）、一次性小活和全局账本（./ledger.ts）都用这一个结构。
 *
 * 只引 zod：schema.ts、settings-schema.ts 都要用它，引别的会成环
 */
import { z } from 'zod'

/** 计价用的两种币。DeepSeek 这些国内厂商按元报价，其余按美元；金额一律记原币种，要合计时再折算（./money.ts） */
export const CURRENCIES = ['CNY', 'USD'] as const
export const Currency = z.enum(CURRENCIES)
export type Currency = z.infer<typeof Currency>

/**
 * 这笔钱按哪份单价算的：
 * - user     用户在模型目录里填的单价
 * - cli      CLI 自己报的（账号登录、Anthropic 自家模型才信，见 ./price.ts）
 * - builtin  面板带的官方价（shared/pricing.ts，带峰谷）
 * - 空       没有单价，算不出来：cost 是 0，不是「不要钱」，界面要说明白
 */
export const SPEND_PRICES = ['user', 'cli', 'builtin', ''] as const
export type SpendPrice = (typeof SPEND_PRICES)[number]

const tokens = z.number().min(0).catch(0).default(0)

export const SpendLine = z.object({
  /** 供应商 id；空是用 CLI 登录着的账号（订阅） */
  api: z.string().default(''),
  /** 记的时候供应商叫什么：后来删了、改名了还认得出来 */
  apiName: z.string().default(''),
  /** 用哪个 CLI 跑的；空是面板直连接口（shared/oneshot） */
  cli: z.string().default(''),
  /** 实际用的模型，不带 CLI 的 provider 前缀 */
  model: z.string().default(''),
  /** 四项 token 的口径和 Task.usage 一致：输入已经含缓存命中和写入 */
  inputTokens: tokens,
  outputTokens: tokens,
  cacheReadTokens: tokens,
  cacheWriteTokens: tokens,
  cost: z.number().min(0).catch(0).default(0),
  currency: Currency.catch('USD').default('USD'),
  price: z.enum(SPEND_PRICES).catch('').default(''),
})
export type SpendLine = z.infer<typeof SpendLine>

/** 同一行还是另起一行：供应商、CLI、模型、币种、单价来源都一样才合成一行 */
export const spendKey = (x: SpendLine) => [x.api, x.cli, x.model, x.currency, x.price].join('\n')

/** 加一笔进去：有同一行就累加，没有就另起一行；返回新数组，不改传进来的 */
export function addSpend<T extends SpendLine>(lines: readonly T[] | undefined, add: T): T[] {
  const list = lines ?? []
  const key = spendKey(add)
  const at = list.findIndex((x) => spendKey(x) === key)
  if (at < 0) return [...list, add]
  const old = list[at]
  const sum: T = {
    ...old,
    apiName: add.apiName || old.apiName,
    inputTokens: old.inputTokens + add.inputTokens,
    outputTokens: old.outputTokens + add.outputTokens,
    cacheReadTokens: old.cacheReadTokens + add.cacheReadTokens,
    cacheWriteTokens: old.cacheWriteTokens + add.cacheWriteTokens,
    cost: old.cost + add.cost,
  }
  return list.map((x, i) => (i === at ? sum : x))
}

/** 有 token 却没有单价的那部分有多少 token：界面上写「另有 N token 没有单价，没算进去」 */
export const unpricedTokens = (lines: readonly SpendLine[] | undefined) =>
  (lines ?? []).filter((x) => !x.price).reduce((n, x) => n + x.inputTokens + x.outputTokens, 0)
