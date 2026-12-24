/** 设置页的三档、对话和角色的模型选择器要列的东西：都从设置现算，不另存 */
import type { Settings } from '../settings-schema.ts'
import { agentRun, orderClis } from '../settings.ts'
import { CLIS, getCli } from '../clis.ts'
import { providerName } from './problem.ts'
import { accountProvider, bareModel, modelRef, parseModelRef, type RefTier } from './ref.ts'
import { autoCli, canRun, modelProtocols, type RunProblem } from './route.ts'
import { pickTier, REF_TIERS, tiersOn } from './tiers.ts'

export interface TierRow {
  tier: RefTier
  /** 实际用的写法（「供应商::模型」）；没启用全局三档时是空串 */
  ref: string
  /** 这一档没填，用哪一档补的：界面标「没有中档，用弱档的」 */
  filledFrom?: RefTier
  /** 供应商 id 和名字、模型名、由哪个 CLI 跑 */
  provider: string
  providerName: string
  model: string
  cli: string
  problem?: RunProblem
}

/** 三档各自实际用谁：启用了全局三档按全局的，没启用时是默认 CLI 自己的三档（ref 为空，界面写「跟随默认 Agent」） */
export function tierRows(settings: Settings): TierRow[] {
  const on = tiersOn(settings.tiers)
  return REF_TIERS.map((tier) => {
    const run = agentRun({ cli: '', model: `@${tier}` }, settings)
    const from = on ? pickTier(settings.tiers, tier) : undefined
    const provider = run.api || accountProvider(run.cli)
    const ref = from?.setting.model ?? ''
    return {
      tier,
      ref,
      ...(from?.filled && { filledFrom: from.from }),
      provider,
      providerName: providerName(provider, settings),
      model: ref ? bareModel(ref) : run.model,
      cli: run.cli,
      ...(run.problem && { problem: run.problem }),
    }
  })
}

export interface ProviderChoice {
  provider: string
  name: string
  models: {
    /** 存进角色 / 对话 / 三档的写法 */
    ref: string
    model: string
    /** 不点名 CLI 时由谁跑；空串是没有能跑它的 */
    cli: string
  }[]
}

/**
 * 模型选择器的全部选项，按供应商分组：先是配好的 API，再是登录着账号的 CLI。
 * accounts：哪些 CLI 登录着账号、各有哪些模型，由服务端探测、调用方传进来（没登录的不要传）
 */
export function providerChoices(settings: Settings, accounts: Record<string, string[]> = {}): ProviderChoice[] {
  const apis = settings.apis.map((api) => ({
    provider: api.id,
    name: api.name,
    models: api.models.map((model) => {
      const protocols = modelProtocols(api, model)
      const cli = api.cli && canRun(api.cli, protocols) ? api.cli : (autoCli(protocols)?.cli ?? '')
      return { ref: modelRef(api.id, model), model, cli }
    }),
  }))
  const own = orderClis(CLIS, settings.cliOrder)
    .filter((c) => c.auth && accounts[c.id]?.length)
    .map((c) => ({
      provider: accountProvider(c.id),
      name: providerName(accountProvider(c.id), settings),
      models: accounts[c.id].map((model) => ({ ref: modelRef(accountProvider(c.id), model), model, cli: c.id })),
    }))
  return [...apis, ...own].filter((p) => p.models.length)
}

/** 一个写法给人看：「DeepSeek · deepseek-v4-pro」；档位、裸模型名、空值返回空串，由调用处按原来的写法显示 */
export function refText(
  model: string | undefined,
  settings: Pick<Settings, 'apis'>,
  name: (m: string) => string = (m) => m,
) {
  const r = parseModelRef(model)
  if (r.kind !== 'provider') return ''
  // 供应商删了：只写模型名，旁边由 problemText 说明
  const who = providerName(r.provider, settings)
  return who ? `${who} · ${name(r.model)}` : name(r.model)
}

/** 供应商卡片上「由谁跑」：点名了用点名的，没点名按协议配 */
export const apiCliName = (api: Settings['apis'][number], model = api.models[0] ?? '') =>
  getCli(api.cli || autoCli(modelProtocols(api, model))?.cli || '')?.name ?? ''
