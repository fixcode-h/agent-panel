/**
 * 一次运行用哪家供应商、哪个 CLI、哪个模型（设计稿 4 期「供应商和 CLI 解绑」）。
 *
 * `routeRun` 只管「选」：把角色 / 对话 / 节点上的 `{ cli, model }` 定成一条 `RunRoute`；
 * `turnSettings` 再把这条结果套成「这一轮的设置」：clis[这一轮的 CLI] 换成走这家供应商的样子。
 * 之后的代码（注入环境变量、并发名额、接会话、写配置文件、算上下文）照旧从 `cliSettings(设置, cli)` 取，不用各自认供应商。
 * 对外只用 shared/settings.ts 的 `agentRun` 和 `runCliSettings`，不要直接调这里的 `routeRun`。
 *
 * 选不了的（供应商删了、没有共同协议、没有能跑它的 CLI）一律带 `problem` 返回，由调用方报给用户，不悄悄换一个
 */
import {
  apiEnvNames,
  apiModelsForProtocol,
  apiProtocols,
  apiProvider,
  modelForProtocol,
  modelsForProtocol,
  type ApiConfig,
  type ApiProtocol,
  API_PROTOCOLS,
} from '../accounts.ts'
import { CLIS, getCli } from '../clis.ts'
import { CliSettings, type Settings, type TierSetting } from '../settings-schema.ts'
import { parseModelRef, type RefTier } from './ref.ts'
import { pickTier, tiersOn } from './tiers.ts'

/** 选不了的原因；说给用户的话在 ./problem.ts */
export type RunProblem =
  /** 设置里已经没有这家供应商了 */
  | { kind: 'provider-gone'; provider: string }
  /** 这家供应商的模型列表里没有这个模型了 */
  | { kind: 'model-gone'; provider: string; model: string }
  /** 角色或对话明确指定了 CLI，但它用不了这家（没有共同的协议，或者要的是别的 CLI 的账号） */
  | { kind: 'cli-mismatch'; provider: string; cli: string; protocols: ApiProtocol[] }
  /** 没有哪个 CLI 登记了自动跑这几种协议 */
  | { kind: 'no-cli'; provider: string; protocols: ApiProtocol[] }

export interface RunRoute {
  cli: string
  /** 交给后面的模型：裸模型名、`@high`（用这个 CLI 自己的三档）或空（用它的默认） */
  model: string
  /**
   * 这一轮走哪家：供应商 id；空串 = 用这个 CLI 登录着的账号；
   * undefined = 没指定，照这个 CLI 自己的登录方式（老配置都是这样）
   */
  api?: string
  protocol?: ApiProtocol
  /** 从哪一档来的（扶持、上下文上限按它取），不是按档选的为空 */
  tier?: RefTier
  /** 全局三档里实际用的那一格：强度、上下文、最大输出从这里取；用 CLI 自己的三档时为空 */
  setting?: TierSetting
  problem?: RunProblem
}

/** 能被 `routeRun` 接受的来源；autoCli 见 shared/tasks/run.ts 的 withTaskModel */
export interface RunSource {
  cli: string
  model?: string
  /** cli 不是谁选的，只是这个对话上一轮用的那个：它跑不了这家时可以换掉 */
  autoCli?: boolean
}

/** 这个模型在这家能走哪几种协议，按 API_PROTOCOLS 的顺序；列表里没有的模型按这家的全部协议算 */
export function modelProtocols(api: ApiConfig, model: string): ApiProtocol[] {
  const all = apiProtocols(api)
  if (!api.models.includes(model)) return all
  const own = all.filter(
    (p) => apiModelsForProtocol(api, p).includes(model) && modelsForProtocol([model], p).length > 0,
  )
  return own.length ? own : all
}

/**
 * 这几种协议默认用哪个 CLI 跑：按 API_PROTOCOLS 的顺序（Anthropic → Responses → Chat）找第一种，
 * CLI 定义里 `auth.api.autoFor` 登记了它的那个。只看定义，不看装没装、停没停用：
 * 没装就悄悄换成另一个的话，同一家供应商在两台机器上表现不一样，用户也不知道为什么（没装由调用方说明白）
 */
export function autoCli(protocols: readonly ApiProtocol[]): { cli: string; protocol: ApiProtocol } | undefined {
  for (const protocol of API_PROTOCOLS) {
    if (!protocols.includes(protocol)) continue
    const def = CLIS.find((c) => c.auth?.api?.autoFor.includes(protocol))
    if (def) return { cli: def.id, protocol }
  }
  return undefined
}

/** 这个 CLI 跑不跑得了这家的这个模型 */
export const canRun = (cli: string, protocols: readonly ApiProtocol[]) =>
  !!getCli(cli)?.auth?.api?.protocols.some((p) => protocols.includes(p))

/** 某个 CLI 跑这家时走哪种协议：它自己的设置里选过的优先，其次这家的主协议，再按顺序取第一种两边都认的 */
function sharedProtocol(settings: Settings, cli: string, api: ApiConfig, protocols: ApiProtocol[]) {
  const can = getCli(cli)?.auth?.api?.protocols ?? []
  const both = protocols.filter((p) => can.includes(p))
  const own = settings.clis[cli]
  if (own?.apiId === api.id && own.apiProtocol && both.includes(own.apiProtocol)) return own.apiProtocol
  return both.includes(api.protocol) ? api.protocol : both[0]
}

/** 能跑这家（这个模型）的全部 CLI：供应商卡片「用哪个 Agent 跑」的选项、没装时说「可以改用」都用它 */
export function clisForApi(api: ApiConfig, model = '') {
  const protocols = modelProtocols(api, model)
  return CLIS.filter((c) => canRun(c.id, protocols)).map((c) => c.id)
}

/**
 * 定下这一次用哪家、哪个 CLI、哪个模型。优先级：
 * 1. 明确指定了 CLI（角色或对话上选的）：就用它。模型写了供应商的，用它跑那家；档位、空、裸模型名用它自己的设置
 * 2. 模型写了供应商（自己写的，或者全局三档换来的）：对话上一轮用的 CLI 跑得了这家就接着用它（会话不断），
 *    跑不了再看供应商上点名的 CLI，没点名按协议配
 * 3. 都没有（没启用全局三档、或者写的是裸模型名）：对话上一轮用的 CLI，再没有就默认 CLI，和以前一样
 */
export function routeRun(a: RunSource, settings: Settings, fallbackCli: () => string): RunRoute {
  const cli = a.autoCli ? '' : a.cli
  const last = a.autoCli ? a.cli : ''
  let ref = parseModelRef(a.model)
  let tier: RefTier | undefined = ref.kind === 'tier' ? ref.tier : undefined
  let setting: TierSetting | undefined
  if (!cli && tiersOn(settings.tiers) && (ref.kind === 'default' || ref.kind === 'tier')) {
    if (ref.kind === 'default') {
      ref = parseModelRef(settings.tiers.defaultModel || '@high')
      tier = ref.kind === 'tier' ? ref.tier : undefined
    }
    if (tier) {
      setting = pickTier(settings.tiers, tier)!.setting
      ref = parseModelRef(setting.model)
    }
  }
  const base = { ...(tier && { tier }), ...(setting && { setting }) }
  if (ref.kind !== 'provider') {
    const model = setting ? setting.model : ref.kind === 'plain' ? ref.model : ref.kind === 'tier' ? `@${ref.tier}` : ''
    return { ...base, cli: cli || last || fallbackCli(), model }
  }
  const { provider, model } = ref
  const fail = (problem: RunProblem, at = cli || last || fallbackCli()): RunRoute => ({
    ...base,
    cli: at,
    model,
    problem,
  })
  if (ref.account !== undefined) {
    if (!getCli(ref.account)?.auth) return fail({ kind: 'provider-gone', provider })
    if (cli && cli !== ref.account) return fail({ kind: 'cli-mismatch', provider, cli, protocols: [] })
    return { ...base, cli: ref.account, model, api: '' }
  }
  const api = settings.apis.find((x) => x.id === provider)
  if (!api) return fail({ kind: 'provider-gone', provider })
  const protocols = modelProtocols(api, model)
  const want = cli || (canRun(last, protocols) ? last : '') || api.cli
  const auto = want ? undefined : autoCli(protocols)
  if (!want && !auto) return fail({ kind: 'no-cli', provider, protocols })
  const use = want || auto!.cli
  const protocol = want ? sharedProtocol(settings, use, api, protocols) : auto!.protocol
  if (!protocol) return fail({ kind: 'cli-mismatch', provider, cli: use, protocols }, use)
  // 模型被从这家的列表里去掉了：老的「CLI 绑一家」那条路会换成列表第一个，这里是用户点名要的，换了就得说
  const allowed = modelsForProtocol(apiModelsForProtocol(api, protocol), protocol)
  const native = allowed.length ? modelForProtocol(model, protocol, allowed) : model
  if (native !== model && !sameBase(native, model)) return fail({ kind: 'model-gone', provider, model }, use)
  return { ...base, cli: use, model: native, api: provider, protocol }
}

/** 只是协议后缀不一样（gpt-5-chat 换成 gpt-5-responses）的算同一个模型 */
const sameBase = (a: string, b: string) => {
  const strip = (m: string) =>
    m.toLowerCase().replace(/-(?:anthropic-messages|anthropic|responses|chat|completions)$/, '')
  return strip(a) === strip(b)
}

/**
 * 写进 CLI 配置的 provider 名在全部供应商里不能重：现在几个对话会同时走不同的供应商，
 * 两个都叫 DeepSeek（一个官方一个中转）时，Pi、Command Code 的配置文件里会互相盖掉地址。重名的补上 id
 */
export function uniqueProvider(apis: Pick<ApiConfig, 'id' | 'name' | 'provider'>[], api: ApiConfig, fallback?: string) {
  const name = apiProvider(api, fallback)
  const taken = apis.some((x) => x.id !== api.id && apiProvider(x, fallback) === name)
  return taken ? `${name.slice(0, 50)}-${api.id.replace(/[^\w-]/g, '').slice(0, 8)}` : name
}

/** 这个 CLI 自己就绑着这一家（设置 → Agent 里选的）：它的环境变量就是为这一家填的 */
export const ownProvider = (settings: Pick<Settings, 'clis'>, cli: string, api: string) =>
  settings.clis[cli]?.authMode === 'api' && settings.clis[cli]?.apiId === api

/**
 * 换到另一家时，这个 CLI 的环境变量里和「发到哪、带谁的密钥」有关的都不能带过去：用户常在那里（或系统环境变量里）填中转的地址和
 * ANTHROPIC_AUTH_TOKEN，新的一家用的是 ANTHROPIC_API_KEY，两个都在时中转的令牌会发到新的一家。
 * 写成空值而不是只删掉：系统环境变量里的也要盖住。新的一家自己的由 cliSettings 加在后面
 */
function strangerEnv(cli: string, env: CliSettings['env']): CliSettings['env'] {
  const auth = getCli(cli)?.auth
  const names = [...apiEnvNames(auth).all, ...(auth?.api?.dropEnv ?? [])]
  return [...env.filter((e) => !names.includes(e.key)), ...names.map((key) => ({ key, value: '' }))]
}

/**
 * 这一轮的设置：把选好的供应商、协议、那一档的强度和上下文套进 clis[route.cli]，其余原样。
 * 没指定供应商、也没用全局三档的（老配置）原样返回同一个对象
 */
export function turnSettings(settings: Settings, route: RunRoute): Settings {
  if (route.problem || (route.api === undefined && !route.setting)) return settings
  const own = CliSettings.parse(settings.clis[route.cli] ?? {})
  const cs: CliSettings = { ...own }
  let apis = settings.apis
  if (route.api !== undefined) {
    cs.authMode = route.api ? 'api' : 'account'
    cs.apiId = route.api
    cs.apiProtocol = route.protocol ?? ''
    if (route.api && !ownProvider(settings, route.cli, route.api)) cs.env = strangerEnv(route.cli, own.env)
    const api = apis.find((x) => x.id === route.api)
    const provider = api && uniqueProvider(apis, api, getCli(route.cli)?.auth?.api?.defaultProvider)
    if (api && provider !== api.provider) apis = apis.map((x) => (x.id === api.id ? { ...x, provider: provider! } : x))
  }
  if (route.tier && route.setting) cs.tiers = { ...own.tiers, [route.tier]: { ...route.setting, model: route.model } }
  return { ...settings, apis, clis: { ...settings.clis, [route.cli]: cs } }
}
