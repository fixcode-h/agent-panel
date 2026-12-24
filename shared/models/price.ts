import { costAt } from '../pricing.ts'
import type { ModelCatalogEntry } from './catalog.ts'

/**
 * 按模型目录里填的单价折算费用（设计报告 Agent P1-4）：CLI 自己不报费用的（Codex、Command Code），
 * 和 CLI 报了但不能信的（别家模型，见 trustsReported）用它。单价是用户填的（ModelCatalogEntry.price，美元 / 百万 token），
 * 没填返回 0，算不算得出来另问 costKnown。
 *
 * 输入 token 已经含缓存命中和写入（CliEvent 的 usage 口径），要先拆出来各按各的价算：以前拿全部输入乘输入价、
 * 又把命中的加了一遍，命中率 90% 时算出来是实际的六七倍，费用上限提前触发（2026-12-24）。
 * 缓存价没填（0）时按输入价算：宁可略高，也不把命中的部分当成不要钱
 */
export function priceCost(
  price: ModelCatalogEntry['price'],
  use: { addInput?: number; addOutput?: number; addCacheRead?: number; addCacheWrite?: number },
): number {
  if (!price) return 0
  return costAt(
    {
      inputTokens: use.addInput ?? 0,
      outputTokens: use.addOutput ?? 0,
      cacheReadTokens: use.addCacheRead ?? 0,
      cacheWriteTokens: use.addCacheWrite ?? 0,
    },
    {
      inputMiss: price.input,
      output: price.output,
      cacheHit: price.cacheRead || price.input,
      cacheWrite: price.cacheWrite || price.input,
    },
  )
}

type Priced = Pick<ModelCatalogEntry, 'vendor' | 'price'>

/**
 * CLI 自己报的费用能不能信：目录认得出是别家模型时不信——Claude Code 接 DeepSeek 时报的数是按 Claude 单价算的，
 * Pi 接面板的 API 时单价登记成 0。目录里没有的模型分不出来，照旧用 CLI 报的
 */
export const trustsReported = (entry: Priced | undefined) => !entry || entry.vendor.toLowerCase() === 'anthropic'

/** 这个模型的费用算不算得出来：算不出来时费用一直是 0，「费用上限」永远到不了，界面和对话里都要直说 */
export const costKnown = (cliReports: boolean, entry: Priced | undefined) =>
  !!entry?.price || (cliReports && trustsReported(entry))
