import {
  apiEndpoint,
  apiProtocols,
  modelsForProtocols,
  withEndpoints,
  type ApiConfig,
  type ApiProtocol,
} from '@shared/accounts'
import { API_VENDORS, findVendor, isVendorUrl, localApi, vendorEndpoint } from '@shared/cli/api-vendors'
import { getCli } from '@shared/clis'
import { t } from '@shared/i18n'
import { apiModelInfo, type ModelCatalogEntry } from '@shared/models/catalog'
import { liftTiers } from '@shared/providers/lift'
import { accountProvider, modelRef, parseModelRef, type RefTier } from '@shared/providers/ref'
import { autoCli, modelProtocols } from '@shared/providers/route'
import { REF_TIERS, suggestTiers, type TierTable } from '@shared/providers/tiers'
import type { Agent, Settings } from '@shared/schema'
import { agentRun } from '@shared/settings'
import { TierSetting } from '@shared/settings-schema'

/** 供应商卡片、加供应商用到的换算：都是「现在的配置 → 要改的几项」，不碰界面（设置 →「模型」第 1 步） */

/** 新建一家：选了厂家就把它支持的协议都勾上，地址留空用厂家的（输入框里当灰字提示） */
export function newApi(name: string, protocol: ApiProtocol = 'openai-chat'): ApiConfig {
  const vendor = findVendor(name)
  const protocols = vendor ? (Object.keys(vendor.urls) as ApiProtocol[]) : [protocol]
  return {
    id: crypto.randomUUID().slice(0, 8),
    name,
    provider: vendor?.provider ?? '',
    protocol: protocols[0],
    baseUrl: '',
    endpoints: Object.fromEntries(protocols.map((p) => [p, ''])),
    apiKey: '',
    authHeader: 'x-api-key',
    models: [],
    modelProtocols: {},
    modelMap: {},
    modelEfforts: {},
    maxConcurrent: 0,
  }
}

/** 接口在本机的（Ollama）不用密钥 */
export const needsKey = (a: ApiConfig) => !localApi(a)

/** 和已有的重名就加序号：选择器、三档里按名字认供应商，两个都叫 DeepSeek 分不清 */
export function freeName(name: string, apis: Pick<ApiConfig, 'name'>[]) {
  const taken = new Set(apis.map((a) => a.name))
  let out = name
  for (let i = 2; taken.has(out); i++) out = `${name} (${i})`
  return out.slice(0, 60)
}

/**
 * 换厂家：名称和协议一起换好，provider 没自己填过时也换成厂家的。
 * 厂家地址只当输入框的提示，不写进真实值；用户自己写过的地址不动，
 * 旧版本自动写进去的厂家地址清掉，免得换厂家后还被它顶着
 */
export function vendorPatch(a: ApiConfig, name: string): Partial<ApiConfig> | undefined {
  const picked = findVendor(name)
  if (!picked) return undefined
  const old = findVendor(a.name)
  const protos = apiProtocols(a)
  // 厂家给了地址的协议都勾上（地址留空用厂家的）；用户自己写过、不是厂家地址的保留
  const endpoints = Object.fromEntries(
    (Object.keys(picked.urls) as ApiProtocol[]).map((p) => {
      const own = protos.includes(p) ? apiEndpoint(a, p) : ''
      return [p, isVendorUrl(own) ? '' : own]
    }),
  )
  // 主协议尽量不变：厂家支持原来的主协议就还用它
  const primary = vendorEndpoint(picked, a.protocol).protocol
  return {
    name: picked.name,
    ...withEndpoints(a, endpoints),
    ...(primary in endpoints ? { protocol: primary, baseUrl: endpoints[primary] } : {}),
    ...(!a.provider.trim() || a.provider === old?.provider ? { provider: picked.provider } : {}),
  }
}

/** 勾选 / 取消一种协议（url 不给是取消），或改它的地址；至少留一种由界面拦（最后一种不给取消） */
export function endpointPatch(a: ApiConfig, p: ApiProtocol, url: string | undefined): Partial<ApiConfig> {
  const next: Partial<Record<ApiProtocol, string>> = Object.fromEntries(
    apiProtocols(a).map((x) => [x, apiEndpoint(a, x)]),
  )
  if (url === undefined) delete next[p]
  else next[p] = url
  return withEndpoints(a, next)
}

/** 加上 / 去掉一个模型；去掉的，它的映射、协议分配也没用了，一起清掉 */
export function toggleModel(a: ApiConfig, m: string): Partial<ApiConfig> {
  const models = a.models.includes(m) ? a.models.filter((x) => x !== m) : [...a.models, m]
  const keep = <V>(table: Record<string, V>) =>
    Object.fromEntries(Object.entries(table).filter(([k]) => models.includes(k))) as Record<string, V>
  return { models, modelMap: keep(a.modelMap), modelProtocols: keep(a.modelProtocols) }
}

/** 按模型记的表（映射、默认强度）改一格；空值是去掉 */
export function setKey(table: Record<string, string>, key: string, value: string) {
  const next = { ...table }
  if (value) next[key] = value
  else delete next[key]
  return next
}

/** 这个模型在哪几种协议下能选：没单独分配的是全部（勾选的协议都能用） */
export function modelProtos(a: ApiConfig, m: string) {
  const protos = apiProtocols(a)
  const only = a.modelProtocols[m]
  return only?.length ? protos.filter((p) => only.includes(p)) : protos
}

/** 给模型勾选 / 取消一种协议；全勾上等于没分配（存储里去掉这一项）。一种都不剩时返回空，由界面提示 */
export function modelProtocolPatch(
  a: ApiConfig,
  m: string,
  p: ApiProtocol,
  on: boolean,
): Partial<ApiConfig> | undefined {
  const protos = apiProtocols(a)
  const cur = modelProtos(a, m)
  const next = on ? protos.filter((x) => x === p || cur.includes(x)) : cur.filter((x) => x !== p)
  if (!next.length) return undefined
  const modelProtocols = { ...a.modelProtocols }
  if (next.length === protos.length) delete modelProtocols[m]
  else modelProtocols[m] = next
  return { modelProtocols }
}

/** 一家读出来很多模型时先勾这么多：聚合平台有几百个，全勾上每个选择器都要翻很久，其余的在「编辑」里再勾 */
const START_MODELS = 40

/**
 * 刚连上的供应商先把哪些模型放进列表：目录里认得的（能聊天写代码的）；一个都不认得时照接口给的前几个。
 * 向量、画图、语音这些目录里没有的不放进来，选了也跑不起来
 */
export function startModels(a: ApiConfig, found: string[], entries?: ModelCatalogEntry[]): string[] {
  const list = modelsForProtocols(found, apiProtocols(a))
  const known = list.filter((m) => apiModelInfo(m, a, entries).matched)
  return (known.length ? known : list).slice(0, START_MODELS)
}

/** 这家预选的三档：默认由谁跑，就优先用那个 Agent 自己写的三档（Claude Code 的 opus / sonnet / haiku） */
export function suggestFor(a: ApiConfig, entries?: ModelCatalogEntry[]) {
  const cli = a.cli || autoCli(modelProtocols(a, a.models[0] ?? ''))?.cli || ''
  const tiers = getCli(cli)?.tiers
  const own = tiers && Object.fromEntries(REF_TIERS.map((k) => [k, tiers[k].model]))
  return suggestTiers(a, { entries, own })
}

export interface ProviderUse {
  kind: 'tier' | 'agent' | 'fallback' | 'cli'
  label: string
}

/** 删掉这家会影响谁：三档、角色、备用顺序、还绑着它的 Agent；删之前列给用户看 */
export function providerUses(
  id: string,
  settings: Pick<Settings, 'tiers' | 'quotaResume' | 'clis'>,
  agents: Pick<Agent, 'name' | 'model'>[],
): ProviderUse[] {
  const uses = (model: string | undefined) => {
    const r = parseModelRef(model)
    return r.kind === 'provider' && r.provider === id
  }
  const tiers: Partial<TierTable> = settings.tiers
  const names = { high: t('高档'), medium: t('中档'), low: t('低档') }
  return [
    ...REF_TIERS.filter((k) => uses(tiers[k]?.model)).map((k) => ({ kind: 'tier' as const, label: names[k] })),
    ...(uses(settings.tiers.defaultModel) ? [{ kind: 'tier' as const, label: t('没选模型时用') }] : []),
    ...agents.filter((a) => uses(a.model)).map((a) => ({ kind: 'agent' as const, label: a.name })),
    ...(settings.quotaResume?.order ?? [])
      .map((f, i) => ({ f, n: i + 1 }))
      .filter(({ f }) => uses(f.model))
      .map(({ n }) => ({ kind: 'fallback' as const, label: t('第 {n} 个备用', { n }) })),
    ...Object.entries(settings.clis)
      .filter(([, c]) => c.authMode === 'api' && c.apiId === id)
      .map(([cli]) => ({ kind: 'cli' as const, label: getCli(cli)?.name ?? cli })),
  ]
}

/** 加供应商时的厂家选项 */
export const vendorNames = () => API_VENDORS.map((v) => v.name)

/**
 * 「改成在这里选」：把现在跟随默认 Agent 的三档原样写进全局三档，改之前改之后跑起来一样。
 * 默认 Agent 走 API 的用迁移那一套（连同供应商上点名的 Agent），走账号的写成「它的账号::模型」
 */
export function takeOverTiers(settings: Settings): Pick<Settings, 'apis' | 'tiers'> {
  const lifted = liftTiers(settings)
  if (lifted) return { apis: lifted.apis, tiers: lifted.tiers }
  const own = settings.clis[agentRun({ cli: '', model: '' }, settings).cli]?.tiers
  const of = (tier: RefTier) => {
    const run = agentRun({ cli: '', model: `@${tier}` }, settings)
    return TierSetting.parse({
      ...own?.[tier],
      model: run.api ? '' : modelRef(accountProvider(run.cli), run.model),
    })
  }
  return { apis: settings.apis, tiers: { high: of('high'), medium: of('medium'), low: of('low'), defaultModel: '' } }
}
