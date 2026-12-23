/**
 * 自动压缩到底按几成来：设置里没亲手选过时是「自动」，由谁决定看模型是不是这个 CLI 自家的。
 * 执行（server/exec/launch-options.ts）、会话栏的「距自动压缩」、设置页的换算都走这里，免得三处说法对不上
 */
import type { CliDefinition } from '../clis.ts'
import { AUTO_COMPACT_DEFAULT, type CliSettings } from '../settings-schema.ts'
import { shownModelName } from './catalog.ts'
import type { ApiConfig } from '../accounts.ts'

type Def = Pick<CliDefinition, 'autoCompactEnv' | 'autoCompactOwn'> | undefined
type Settings = Pick<CliSettings, 'autoCompact' | 'autoCompactSet'> & Partial<Pick<CliSettings, 'env'>>

/**
 * 用户亲手选过百分比没有。旧设置里没有 autoCompactSet：不是默认的 70 就一定是选过的；
 * 正好是 70 的分不清（保存设置时会把默认值一起写进去），按没选过算，在设置里再选一次 70% 就按 70%
 */
export const autoCompactChosen = (cs: Settings) => !!cs.autoCompactSet || cs.autoCompact !== AUTO_COMPACT_DEFAULT

/** 这一轮按百分之几压缩；0 是不传给 CLI、由它自己决定 */
export function autoCompactPct(def: Def, cs: Settings, model: string, api?: Pick<ApiConfig, 'modelMap'>): number {
  if (autoCompactChosen(cs)) return cs.autoCompact
  // 没在下拉里选、但在「环境变量」里自己写了的，也是用户亲手定的，不拿默认值盖掉
  const own = Number(cs.env?.filter((e) => e.key === def?.autoCompactEnv).at(-1)?.value)
  if (own > 0) return own
  return cliOwnModel(def, model, api) ? 0 : AUTO_COMPACT_DEFAULT
}

/** 是不是这个 CLI 自家的模型（定义的 autoCompactOwn）。没指定模型时 CLI 用自己的默认模型，也算；API 里映射成别家模型的不算 */
export function cliOwnModel(def: Def, model: string, api?: Pick<ApiConfig, 'modelMap'>) {
  return !!def?.autoCompactOwn && (!model || new RegExp(def.autoCompactOwn, 'i').test(shownModelName(model, api)))
}

/** 到多少 token 压缩；0 是由 CLI 自己决定，算不出来 */
export const autoCompactTokens = (pct: number, context: number) => Math.floor((context * pct) / 100)
