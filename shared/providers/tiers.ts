/**
 * 全局三档（settings.tiers）：强、中、弱各是「哪家的哪个模型」，可以来自不同供应商（设计稿 4 期）。
 *
 * 一档都没填 = 没启用：角色和对话照旧用默认 CLI 自己的三档（clis[x].tiers），账号登录的老用户行为不变。
 * 填了任意一档 = 启用：没指定 CLI 的角色、对话、工作流节点都按它走；明确指定了 CLI 的照旧用那个 CLI 自己的三档。
 * 没填的那一档用别的档补（先低后高，见 FILL），补出来的不写进设置，界面上按 `filled` 标出来：
 * 写死进去的话，用户后来换了弱档，中档还停在旧的那个上，看不出是补的
 */
import type { ApiConfig } from '../accounts.ts'
import type { GlobalTiers, TierSetting } from '../settings-schema.ts'
import { apiModelInfo, type ModelCatalogEntry } from '../models/catalog.ts'
import type { RefTier } from './ref.ts'

export const REF_TIERS: readonly RefTier[] = ['high', 'medium', 'low']

export type TierTable = Record<RefTier, TierSetting>
export type { GlobalTiers }

/** 缺的那一档找谁补：先用低一档的（不让人不知不觉多花钱），没有更低的才往上找 */
const FILL: Record<RefTier, readonly RefTier[]> = {
  high: ['high', 'medium', 'low'],
  medium: ['medium', 'low', 'high'],
  low: ['low', 'medium', 'high'],
}

/** 全局三档启用了没有：填了任意一档就算 */
export const tiersOn = (tiers: Partial<TierTable> | undefined) => REF_TIERS.some((t) => !!tiers?.[t]?.model)

/** 某一档实际用哪一格：from 和要的不一样就是补的；一档都没填时为空 */
export function pickTier(
  tiers: Partial<TierTable> | undefined,
  tier: RefTier,
): { from: RefTier; setting: TierSetting; filled: boolean } | undefined {
  for (const from of FILL[tier]) {
    const setting = tiers?.[from]
    if (setting?.model) return { from, setting, filled: from !== tier }
  }
  return undefined
}

/**
 * 加完供应商后按模型目录预填三档，给用户确认（不自动存）。返回的是这家的模型名，没有对应档的留空，由 pickTier 去补。
 * - own：这家默认用的那个 CLI 在定义里写的三档（Claude Code 的 opus / sonnet / haiku）：列表里有就用它，
 *   不然按目录「最新的排前面」会给 Anthropic 官方填上最贵的那个
 * - 聚合平台（OpenRouter、硅基流动）一家能给出好几个厂商的模型：三档都从凑得最齐的那个厂商里挑，不东拼西凑
 * - 目录里一个都认不出来（自己部署的、Ollama）：强档填列表第一个，另外两档留空
 */
export function suggestTiers(
  api: Pick<ApiConfig, 'models' | 'protocol' | 'modelMap'>,
  opts: { entries?: ModelCatalogEntry[]; own?: Partial<Record<RefTier, string>> } = {},
): Record<RefTier, string> {
  const out: Record<RefTier, string> = { high: '', medium: '', low: '' }
  const known = api.models.flatMap((model) => {
    const { entry } = apiModelInfo(model, api, opts.entries)
    return entry ? [{ model, entry }] : []
  })
  if (!known.length) return { ...out, high: api.models[0] ?? '' }
  const byVendor = new Map<string, typeof known>()
  for (const k of known) byVendor.set(k.entry.vendor, [...(byVendor.get(k.entry.vendor) ?? []), k])
  const covered = (list: typeof known) => new Set(list.map((k) => k.entry.tier)).size
  // Map 按出现的先后排，sort 是稳定的：凑得一样齐时用接口先列出来的那个厂商
  const pool = [...byVendor.values()].sort((a, b) => covered(b) - covered(a))[0]
  // 目录里同一个厂商新的排在前面，按它挑最新的
  const order = opts.entries
  const rank = (e: ModelCatalogEntry) => (order ? order.indexOf(e) : 0)
  for (const tier of REF_TIERS) {
    const own = opts.own?.[tier]
    const list = pool.filter((k) => k.entry.tier === tier)
    const best = [...list].sort((a, b) => rank(a.entry) - rank(b.entry) || a.model.length - b.model.length)[0]
    out[tier] = own && api.models.includes(own) ? own : (best?.model ?? '')
  }
  return out
}
