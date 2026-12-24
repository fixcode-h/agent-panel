import { z } from 'zod'
import { apiBaseUrl, localApi } from './cli/api-vendors.ts'

/**
 * 账号和 API：每个 CLI 可以用「账号」（浏览器登录的订阅账号）或「API」（全局设置里配的接口 + 密钥）。
 * 这里是前后端共用的结构，和怎么把 API 交给各个 CLI 的规则（写在 CLI 的定义里，见 shared/clis.ts）。
 */

/** API 的协议：决定哪些 CLI 能用它 */
export const API_PROTOCOLS = ['anthropic', 'openai-responses', 'openai-chat'] as const
export type ApiProtocol = (typeof API_PROTOCOLS)[number]

export const API_PROTOCOL_LABEL: Record<ApiProtocol, string> = {
  anthropic: 'Anthropic Messages',
  'openai-responses': 'OpenAI Responses',
  'openai-chat': 'OpenAI Chat Completions',
}

/** 协议的短名：地方窄、只要能区分开时用（API 配置里每个模型的协议勾选） */
export const API_PROTOCOL_SHORT: Record<ApiProtocol, string> = {
  anthropic: 'Anthropic',
  'openai-responses': 'Responses',
  'openai-chat': 'Chat',
}

/** 模型名里的协议后缀；不带后缀的是通用模型，所有协议都能用 */
const PROTOCOL_MODEL_SUFFIX: Record<ApiProtocol, string[]> = {
  anthropic: ['-anthropic', '-anthropic-messages'],
  'openai-responses': ['-responses'],
  'openai-chat': ['-chat', '-completions'],
}
const MODEL_SUFFIXES = [...new Set(Object.values(PROTOCOL_MODEL_SUFFIX).flat())]
const modelSuffix = (model: string) => {
  const lower = model.toLowerCase()
  return MODEL_SUFFIXES.find((s) => lower.endsWith(s)) ?? ''
}

/** 按协议过滤模型：带其他协议后缀的隐藏，不带后缀的通用模型保留 */
export function modelsForProtocol(models: string[], protocol?: ApiProtocol): string[] {
  if (!protocol) return models
  const own = PROTOCOL_MODEL_SUFFIX[protocol] ?? []
  return models.filter((m) => {
    const s = modelSuffix(m)
    return !s || own.includes(s)
  })
}

/** 按几种协议过滤模型：带后缀的模型只要有一种协议对得上就保留（一个 API 同时支持几种协议时用） */
export function modelsForProtocols(models: string[], protocols: ApiProtocol[]): string[] {
  if (!protocols.length) return models
  return models.filter((m) => protocols.some((p) => modelsForProtocol([m], p).length))
}

/** 当前模型是别的协议后缀时，换成同一个模型在当前协议下的后缀；没有就回退到第一个可用的 */
export function modelForProtocol(model: string, protocol: ApiProtocol | undefined, models: string[]): string {
  if (!protocol || !model) return model
  const own = PROTOCOL_MODEL_SUFFIX[protocol] ?? []
  const suffix = modelSuffix(model)
  if (!suffix) return models.includes(model) ? model : (models[0] ?? model)
  if (own.includes(suffix)) return models.includes(model) ? model : (models[0] ?? model)
  for (const target of own) {
    const swapped = model.slice(0, -suffix.length) + target
    if (models.includes(swapped)) return swapped
  }
  // 没有当前协议的版本时用同名的通用模型（不带后缀也支持所有协议），
  // 别直接跳到第一个模型：那会把整档的模型都换成另一个
  const base = model.slice(0, -suffix.length)
  if (models.includes(base)) return base
  return models[0] ?? model
}

/** 从展示名生成 CLI 配置里的 provider 名；只保留 ASCII 标识符字符 */
export function providerSlug(name: string) {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60)
}

/** 全局设置里的一个 API：接口地址、密钥和可用的模型 */
export const ApiConfig = z.object({
  id: z.string().min(1),
  name: z.string().trim().min(1).max(60),
  /**
   * 写进 CLI 配置的 provider 名。识别到的 API 用配置文件里的键（如 tokenapi），
   * 新建的留空时从 name 生成，避免把展示名直接当成机器标识。
   */
  provider: z
    .string()
    .trim()
    .max(60)
    .regex(/^[A-Za-z0-9_-]*$/)
    .default(''),
  /**
   * 主协议和它的地址：读模型列表、测试连接、按协议过滤模型用这一个。
   * 支持几种协议时它是 endpoints 里排在最前的那个（界面改 endpoints 时同步改它），老配置只有这一对
   */
  protocol: z.enum(API_PROTOCOLS).default('openai-chat'),
  baseUrl: z.string().trim().default(''),
  /**
   * 一个 API 同时支持的几种协议，每种可以有自己的接口地址（留空用厂家按协议给的默认地址），密钥共用一个。
   * 有这个键就表示支持这种协议；整个为空的老配置只支持 protocol 那一种，地址是 baseUrl（见 apiProtocols / apiEndpoint）。
   * Agent 选这个 API 时再选用哪种协议（CliSettings.apiProtocol），交给 Agent 前用 apiForProtocol 换成那种协议的地址
   */
  endpoints: z.record(z.string(), z.string().trim()).default({}),
  apiKey: z.string().default(''),
  /** Anthropic 协议：密钥用哪种方式带（x-api-key，或 Authorization: Bearer） */
  authHeader: z.enum(['x-api-key', 'bearer']).default('x-api-key'),
  /** 这个 API 可用的模型（可以从接口读取，也可以自己填）；第一个是默认 */
  models: z.array(z.string().trim().min(1)).default([]),
  /**
   * 模型映射：模型名 → 模型目录里的另一个模型。自动识别不准时，上下文和最大输出按映射到的配置算；
   * 发给 CLI 的仍然是原来的模型名
   */
  modelMap: z.record(z.string(), z.string()).default({}),
  /**
   * 每个模型能在哪几种协议下用：模型名 → 协议列表。没有这一项的模型所有协议都能用；
   * 一个 API 同时支持几种协议时，各协议可以分配不同的可选模型（apiForProtocol 按它过滤）
   */
  modelProtocols: z.record(z.string(), z.array(z.enum(API_PROTOCOLS))).default({}),
  /** 每个模型的默认思考强度：模型名 → 强度 id；没有时用模型目录里的默认值 */
  modelEfforts: z.record(z.string(), z.string()).default({}),
  /**
   * 并发上限：用这个 API 同时在请求模型的对话和子任务最多几个，多的排队等前面的释放（见 server/cli/api-slots.ts）。
   * 0 不限制。按 API 计，不是全局：不同厂家的限流各算各的
   */
  maxConcurrent: z.number().int().min(0).max(999).default(0),
  /**
   * 用哪个 CLI 跑这家的模型；没有就按协议自动配（shared/providers/route.ts 的 autoCli）。
   * 只管没指定 CLI 的角色和对话；能选的是 clisForApi 列出来的那几个
   */
  cli: z.string().trim().max(40).optional(),
})
export type ApiConfig = z.infer<typeof ApiConfig>

/** 这个 API 支持哪些协议，按 API_PROTOCOLS 的顺序；没配 endpoints 的老配置只有 protocol 那一种 */
export function apiProtocols(api: Pick<ApiConfig, 'protocol' | 'endpoints'>): ApiProtocol[] {
  const own = API_PROTOCOLS.filter((p) => p in (api.endpoints ?? {}))
  return own.length ? own : [api.protocol]
}

/** 某种协议用的接口地址（用户填的，留空时由 apiBaseUrl 补厂家默认）；不支持这种协议时为空 */
export function apiEndpoint(api: Pick<ApiConfig, 'protocol' | 'baseUrl' | 'endpoints'>, protocol: ApiProtocol) {
  const own = api.endpoints ?? {}
  if (API_PROTOCOLS.some((p) => p in own)) return own[protocol] ?? ''
  return protocol === api.protocol ? api.baseUrl : ''
}

/**
 * 换成用某种协议时的 API：protocol、baseUrl 改成这种协议的。交给 CLI、查模型目录、写配置文件的代码
 * 都只看 protocol / baseUrl，选定协议后统一经过这里，别的地方不用知道一个 API 有几种协议
 */
export function apiForProtocol(api: ApiConfig, protocol: ApiProtocol): ApiConfig {
  const models = apiModelsForProtocol(api, protocol)
  if (api.protocol === protocol && !Object.keys(api.endpoints ?? {}).length && models.length === api.models.length)
    return api
  return { ...api, protocol, baseUrl: apiEndpoint(api, protocol), models }
}

/** 某种协议下能选的模型：没单独分配协议的模型都算，分配了的只在列出的协议下出现；顺序不变（第一个是默认） */
export function apiModelsForProtocol(api: Pick<ApiConfig, 'models' | 'modelProtocols'>, protocol: ApiProtocol) {
  return api.models.filter((m) => {
    const only = api.modelProtocols?.[m]
    return !only?.length || only.includes(protocol)
  })
}

/**
 * 改了支持的协议或地址之后的 endpoints 和主协议：主协议跟着排在最前的那个走，
 * 一种都没勾时保留原来的主协议（API 不能一种协议都不支持）
 */
export function withEndpoints(api: ApiConfig, endpoints: Partial<Record<ApiProtocol, string>>): Partial<ApiConfig> {
  const kept = Object.fromEntries(
    API_PROTOCOLS.filter((p) => endpoints[p] !== undefined).map((p) => [p, endpoints[p] ?? '']),
  ) as Record<string, string>
  const first = API_PROTOCOLS.find((p) => p in kept)
  if (!first) return { endpoints: { [api.protocol]: apiEndpoint(api, api.protocol) } }
  return { endpoints: kept, protocol: first, baseUrl: kept[first] }
}

/**
 * Agent 用这个 API 时走哪种协议：选过且两边都支持的优先；没选过（老设置）或选的已经不支持时，
 * 先用 API 的主协议，再按 API_PROTOCOLS 的顺序取第一种两边都支持的。两边没有共同的协议时为空
 */
export function cliApiProtocol(
  auth: { api?: { protocols: ApiProtocol[] } } | undefined,
  api: Pick<ApiConfig, 'protocol' | 'endpoints'> | undefined,
  preferred?: string,
): ApiProtocol | undefined {
  const cli = auth?.api?.protocols
  if (!cli || !api) return undefined
  const both = apiProtocols(api).filter((p) => cli.includes(p))
  if (preferred && both.includes(preferred as ApiProtocol)) return preferred as ApiProtocol
  if (both.includes(api.protocol)) return api.protocol
  return both[0]
}

/** Agent 实际要用的 API：换成选定协议的地址；协议对不上时为空 */
export function cliApi(
  auth: { api?: { protocols: ApiProtocol[] } } | undefined,
  api: ApiConfig | undefined,
  preferred?: string,
): ApiConfig | undefined {
  const p = cliApiProtocol(auth, api, preferred)
  return api && p ? apiForProtocol(api, p) : undefined
}

/** CLI 配置里的 provider 名：显式值优先，否则从 API 名称生成 */
export function apiProvider(api: Pick<ApiConfig, 'name' | 'provider'>, fallback = 'agentpanel') {
  return (api.provider.trim() || providerSlug(api.name) || fallback).slice(0, 60)
}

/** 改配置文件里的一些键（JSON / TOML / .env）：set 的键可以写成 a.b.c；占位见 fillTemplate */
export const JsonEdit = z.object({
  file: z.string().min(1),
  /** 配置文件格式：JSON、TOML（Codex）或 .env */
  format: z.enum(['json', 'toml', 'env']).default('json'),
  set: z.record(z.string(), z.unknown()).default({}),
  /** 浅合并还是直接替换；合并时对象递归合并，数组仍然替换 */
  merge: z.boolean().default(false),
  unset: z.array(z.string()).default([]),
})
export type JsonEdit = z.infer<typeof JsonEdit>

/**
 * CLI 自己的配置里 API 写在哪：识别出来后可以存进全局的 API 列表给别的 CLI 用。
 * 每一项的键名按顺序取第一个有值的；值写成 $NAME / ${NAME}，或者正好是一个存在的环境变量名时，取那个环境变量
 */
export const ApiSource = z.object({
  /** 配置文件（~ 是用户目录，${ENV:-默认值} 先取环境变量）；不写表示看环境变量（系统的加上这个 CLI 设置里的） */
  file: z.string().default(''),
  format: z.enum(['json', 'toml', 'env']).default('json'),
  /** 配置所在的键（a.b）；不写是整个文件 */
  at: z.string().default(''),
  /** at 下面每个子键各是一个 API（例如 Codex 的 model_providers.<名字>） */
  each: z.boolean().default(false),
  /** 读不到协议写法时用的协议 */
  protocol: z.enum(API_PROTOCOLS),
  /** 协议写法 → 协议；不写时用 api.wire 反查 */
  wire: z.record(z.string(), z.enum(API_PROTOCOLS)).default({}),
  /** 接口地址的键；都没有值时用 defaultBaseUrl */
  baseUrl: z.array(z.string()).default([]),
  defaultBaseUrl: z.string().default(''),
  /** 密钥的键；bearerKey 里的是用 Authorization: Bearer 发的（Anthropic 的 ANTHROPIC_AUTH_TOKEN） */
  apiKey: z.array(z.string()).default([]),
  bearerKey: z.array(z.string()).default([]),
  /** 值是环境变量名的键（例如 Codex 的 env_key） */
  keyEnv: z.array(z.string()).default([]),
  /** 模型的键：字符串、字符串数组、[{ id }] 或以模型名为键的对象都认 */
  models: z.array(z.string()).default([]),
  /** 协议写法的键 */
  wireKey: z.array(z.string()).default([]),
  /** 名字的键；不写时用子键名 */
  name: z.array(z.string()).default([]),
})
export type ApiSource = z.infer<typeof ApiSource>

/** 识别到的一个 API：来自哪个 CLI 的哪个配置 */
export interface DetectedApi {
  cli: string
  /** 配置文件路径，或「环境变量」 */
  source: string
  api: ApiConfig
}

/** 接口地址的比较键：忽略末尾的 / 和常见的 /v1、/v1beta 后缀；也是各 CLI 地址写法里的 {root} */
export const apiBase = (url: string) =>
  url
    .trim()
    .replace(/\/+$/, '')
    .replace(/\/v1(?:beta)?$/i, '')

/** 两个 API 是不是同一个：接口地址和密钥一样；协议只是使用方式，不参与判断 */
export const sameApi = (a: Pick<ApiConfig, 'baseUrl' | 'apiKey'>, b: typeof a) =>
  apiBase(a.baseUrl) === apiBase(b.baseUrl) && a.apiKey === b.apiKey

/**
 * 面板启动 CLI 时放密钥的环境变量名：CLI 配置里只写对它的引用（$AGENT_PANEL_API_KEY、Codex 的 env_key），
 * 密钥本身不落盘（CLI 定义的 api.env）。配置里引用这个名字的 provider 是面板写的：不算用户自己配的 API，
 * 清理时也不要求密钥对得上（值只是引用，不是密钥）。早期版本也用过这个名字，判断方式相同。
 */
export const PANEL_KEY_ENV = 'AGENT_PANEL_API_KEY'
/** 本机的接口没填密钥时放的占位（见 apiInjection） */
const NO_KEY = 'none'
/** 配置里的值是 $NAME、${NAME} 或 NAME 时取出名字 */
const KEY_REF = /^\$?\{?(\w+)\}?$/
/** 配置里的密钥是不是面板的环境变量引用（见 PANEL_KEY_ENV） */
export function isLegacyPanelKey(v: unknown) {
  if (typeof v !== 'string') return false
  return KEY_REF.exec(v.trim())?.[1] === PANEL_KEY_ENV
}

/**
 * API 方式只保留一份接口配置：把地址（忽略 /v1）和密钥都一样的旧 provider 删掉，
 * 保留正在用的那一个；不同接口的 provider 不动。返回有没有改动。
 * 密钥还是面板旧占位名的，只看地址：那个值不是能用的密钥，留着也用不了。
 * keep 是设置里现在这些供应商的名字：同一个地址可以有两家（两把密钥），别的对话正用着的那条不能当旧的删。
 */
export function pruneProviderEntries(
  data: unknown,
  at: string,
  active: string,
  api: Pick<ApiConfig, 'baseUrl' | 'apiKey'>,
  keys: { baseUrl: string; apiKey: string },
  keep?: ReadonlySet<string>,
): boolean {
  if (!api.baseUrl || !api.apiKey) return false
  let box: unknown = data
  for (const part of at.split('.')) {
    if (!box || typeof box !== 'object' || Array.isArray(box)) return false
    box = (box as Record<string, unknown>)[part]
  }
  if (!box || typeof box !== 'object' || Array.isArray(box)) return false
  const providers = box as Record<string, unknown>
  if (!(active in providers)) return false
  let changed = false
  for (const [name, p] of Object.entries(providers)) {
    if (name === active || keep?.has(name) || !p || typeof p !== 'object' || Array.isArray(p)) continue
    const rec = p as Record<string, unknown>
    const baseUrl = rec[keys.baseUrl]
    const apiKey = rec[keys.apiKey]
    if (typeof baseUrl !== 'string' || typeof apiKey !== 'string') continue
    if (sameApi(isLegacyPanelKey(apiKey) ? { baseUrl, apiKey: api.apiKey } : { baseUrl, apiKey }, api)) {
      delete providers[name]
      changed = true
    }
  }
  return changed
}

/** 键存在但值不是非空字符串时删掉这个键；返回有没有改动 */
const dropEmptyValue = (rec: Record<string, unknown>, key: string) => {
  if (!(key in rec)) return false
  const v = rec[key]
  if (typeof v === 'string' && v.trim()) return false
  delete rec[key]
  return true
}

/**
 * 删掉配置里值为空的 baseUrl 键（provider 层和它 models 条目层）：
 * Pi 的 models.json 只在 baseUrl 出现时要求至少 1 个字符，空字符串会让整份文件被判为无效；
 * 内置 provider 本来就可以不给地址，models 条目也能自己带地址，所以不能删整个 provider——
 * 只去掉这个空键，provider、models 和用户其它配置都保留。返回有没有改动。
 */
export function dropEmptyBaseUrl(data: unknown, at: string, baseUrlKey: string): boolean {
  let box: unknown = data
  for (const part of at.split('.')) {
    if (!box || typeof box !== 'object' || Array.isArray(box)) return false
    box = (box as Record<string, unknown>)[part]
  }
  if (!box || typeof box !== 'object' || Array.isArray(box)) return false
  let changed = false
  for (const p of Object.values(box as Record<string, unknown>)) {
    if (!p || typeof p !== 'object' || Array.isArray(p)) continue
    const provider = p as Record<string, unknown>
    if (dropEmptyValue(provider, baseUrlKey)) changed = true
    if (!Array.isArray(provider.models)) continue
    for (const m of provider.models) {
      if (!m || typeof m !== 'object' || Array.isArray(m)) continue
      if (dropEmptyValue(m as Record<string, unknown>, baseUrlKey)) changed = true
    }
  }
  return changed
}

/**
 * API 方式只保留 API 里配的模型：provider 的 models 对象里多出来的旧模型删掉。
 * keep 为空时不动，避免把配置删空。返回有没有改动。
 */
export function pruneModelEntries(data: unknown, at: string, keep: string[]): boolean {
  if (!keep.length) return false
  let box: unknown = data
  for (const part of at.split('.')) {
    if (!box || typeof box !== 'object' || Array.isArray(box)) return false
    box = (box as Record<string, unknown>)[part]
  }
  if (!box || typeof box !== 'object' || Array.isArray(box)) return false
  const models = box as Record<string, unknown>
  const want = new Set(keep)
  let changed = false
  for (const name of Object.keys(models)) {
    if (want.has(name)) continue
    delete models[name]
    changed = true
  }
  return changed
}

/**
 * 按模型逐个改写模型条目里的一个键；返回有没有改动。
 * 模型条目可以是对象（键是模型名，例如 Command Code 的 providers.json），也可以是数组（每项有 id，例如 Pi 的 models.json）。
 * valueFor 返回 undefined 的模型保持原样（目录里不认识的模型不动用户配置）。
 */
export function setModelField(data: unknown, at: string, key: string, valueFor: (model: string) => unknown): boolean {
  let models: unknown = data
  for (const part of at.split('.')) {
    if (!models || typeof models !== 'object' || Array.isArray(models)) return false
    models = (models as Record<string, unknown>)[part]
  }
  if (!models || typeof models !== 'object') return false
  let changed = false
  const entries: [string, unknown][] = Array.isArray(models)
    ? models.map((entry, i) => [String(i), entry])
    : Object.entries(models as Record<string, unknown>)
  for (const [id, entry] of entries) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue
    const rec = entry as Record<string, unknown>
    const model = typeof rec.id === 'string' && rec.id ? rec.id : id
    const value = valueFor(model)
    if (value === undefined || JSON.stringify(rec[key]) === JSON.stringify(value)) continue
    rec[key] = value
    changed = true
  }
  return changed
}

/**
 * 把模型条目里的思考强度改成 effortsFor 返回的值；返回有没有改动。
 * 值可以是强度列表（Command Code 的 reasoningEfforts），也可以是布尔（Pi 的 reasoning：这个模型能不能调强度）。
 * effortsFor 返回 undefined 的模型保持原样（目录里不认识的模型不动用户配置）。
 */
export function setModelEfforts(
  data: unknown,
  at: string,
  key: string,
  effortsFor: (model: string) => unknown,
): boolean {
  return setModelField(data, at, key, effortsFor)
}

/**
 * 把模型条目里的「能接收哪些输入」改成 inputFor 返回的值；返回有没有改动。
 * inputFor 返回 undefined 的模型保持原样（目录里没登记的模型不靠猜），
 * 免得把用户手写在 CLI 配置里的能力声明抹掉。
 */
export function setModelInput(
  data: unknown,
  at: string,
  key: string,
  inputFor: (model: string) => string[] | undefined,
): boolean {
  return setModelField(data, at, key, inputFor)
}

/**
 * 把模型条目里的上下文窗口、最大输出改成 limitsFor 返回的数值；返回有没有改动。
 * 模型条目可以是对象（键是模型名，例如 Command Code 的 providers.json），也可以是数组（每项有 id，例如 Pi 的 models.json）。
 * limitsFor 返回 undefined 的模型保持原样（目录里不认识的模型不动用户配置）。
 */
export function setModelLimits(
  data: unknown,
  at: string,
  keys: { context?: string; maxOutput?: string },
  limitsFor: (model: string) => { context?: number; maxOutput?: number } | undefined,
): boolean {
  let models: unknown = data
  for (const part of at.split('.')) {
    if (!models || typeof models !== 'object' || Array.isArray(models)) return false
    models = (models as Record<string, unknown>)[part]
  }
  if (!models || typeof models !== 'object') return false
  let changed = false
  for (const [id, entry] of Object.entries(models as Record<string, unknown>)) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue
    const rec = entry as Record<string, unknown>
    const model = typeof rec.id === 'string' && rec.id ? rec.id : id
    const limit = limitsFor(model)
    if (!limit) continue
    for (const [field, key] of [
      ['context', keys.context],
      ['maxOutput', keys.maxOutput],
    ] as const) {
      const value = limit[field]
      if (!key || !value || rec[key] === value) continue
      rec[key] = value
      changed = true
    }
  }
  return changed
}

/** CLI 怎么用账号登录、凭据存在哪、怎么改用 API */
export const CliAuth = z.object({
  /** 账号登录页上的提醒（例如这个 CLI 对账号类型有限制） */
  accountNote: z.string().default(''),
  /**
   * 检查某个提供方的凭据能不能用（例如 Pi 的 `auth check --json --provider {provider}`）：输出 JSON，
   * status 字段等于 ready 算就绪，reason 是原因。查的是设置里用到的模型的提供方（模型 ID「provider/model」的前一段）
   */
  check: z
    .object({
      args: z.array(z.string()).min(1),
      status: z.string().default('status'),
      ready: z.string().default('ready'),
      reason: z.string().default('reason'),
      authType: z.string().default('authType'),
    })
    .optional(),
  /** 登录的命令行参数（会打开浏览器）；不写表示这个 CLI 不能在面板里登录 */
  login: z.array(z.string()).default([]),
  /**
   * 已经登录着的时候，再跑登录命令会直接说「已登录」并以退出码 0 退出、不改凭据文件（Command Code 的
   * `cmdc login` 输出「Already logged in」）。别的 CLI 登录一定写凭据，面板按「凭据变了没有」判断成功；
   * 这种 CLI 只看凭据会把自己的已登录状态判成登录失败，所以要单独标出来：退出码 0 且读得到凭据就算成功
   */
  loginAlreadyLoggedIn: z.boolean().default(false),
  /** 登录时从 stdin 写进去的内容（例如要确认的 y） */
  loginStdin: z.string().default(''),
  /**
   * 登录命令要终端才能跑（用 Ink 这类终端界面库写的，例如 Command Code）：面板让它以为 stdin 是终端，
   * 不然一启动就报 raw mode 不支持、浏览器也打不开（见 server/exec/process.ts 的 withFakeTty）。只对 Node 写的 CLI 有用
   */
  loginTty: z.boolean().default(false),
  /** 登录前先改的配置 */
  loginEdits: z.array(JsonEdit).default([]),
  /** 凭据所在的目录：~ 是用户目录，${ENV:-默认值} 先取环境变量 */
  home: z.string().min(1),
  /** 凭据文件（相对 home）：保存账号就是把它们存起来，切换账号就是写回去 */
  files: z.array(z.string()).default([]),
  /** 其他 JSON 文件里属于账号的键（例如 Claude Code 在 .claude.json 里记着账号信息） */
  fields: z.array(z.object({ file: z.string(), keys: z.array(z.string()) })).default([]),
  /** macOS 钥匙串里的条目名（Claude Code 在 macOS 上把凭据放在钥匙串） */
  keychain: z.string().default(''),
  /** 从凭据里认出是哪个账号（邮箱）的方式；none 表示认不出，用保存时起的名字 */
  identity: z.enum(['claude', 'codex', 'none']).default('none'),
  /** 改用 API 时怎么交给 CLI */
  api: z
    .object({
      /** 能用哪些协议的 API */
      protocols: z.array(z.enum(API_PROTOCOLS)).min(1),
      /**
       * 没指定 CLI 时，哪几种协议的供应商自动交给它跑（shared/providers/route.ts 的 autoCli）。
       * 一种协议只登记一个 CLI；不写就是能用但不自动选（Command Code 三种协议都认，要用它在供应商上点名）
       */
      autoFor: z.array(z.enum(API_PROTOCOLS)).default([]),
      /** API 没有指定 provider 时用这个名字写进 CLI 配置 */
      defaultProvider: z.string().default('agentpanel'),
      /**
       * API 模式下模型从哪里来：cli 从 CLI 自己的配置/列表读（API 会先写进 CLI 配置）；
       * api 直接用全局 API 里配的模型（例如只通过环境变量接收配置的 CLI）
       */
      modelSource: z.enum(['cli', 'api']).default('api'),
      /** 模型 ID 的前缀模板，例如 "{provider}/"；配置里写模型时会把同样的前缀去掉 */
      modelPrefix: z.string().default(''),
      /**
       * 启动 CLI 时加的环境变量；值为空的不加。密钥只走这里（{apiKey}），不写进配置文件，
       * 也不放进命令行参数（参数会出现在进程列表里，本机其他用户也看得到）
       */
      env: z.record(z.string(), z.string()).default({}),
      /** 启动 CLI 时加的命令行参数：只放接口地址、provider 这类不算密钥的 */
      args: z.array(z.string()).default([]),
      /**
       * 改用 API 时要改的配置文件：只写 CLI 只认配置文件的部分（地址、模型列表），密钥写成对 env 的引用。
       * 路径以 {panelDir} 开头的在面板自己的数据目录里（ADR 0104 四期）：CLI 能在启动时从别处读配置的
       * （Pi 的扩展）就放这里，不动 CLI 自己的目录，也不算外写
       */
      edits: z.array(JsonEdit).default([]),
      /**
       * 和 edits 一起放进面板目录的文本文件：路径（以 {panelDir} 开头）→ 内容，都填模板。
       * Pi 靠它放一个扩展，由 args 里的 -e 带上：扩展把面板目录里那份模型表登记成 Pi 的提供方
       */
      files: z.record(z.string(), z.string()).default({}),
      /**
       * 旧版本把提供方写在 CLI 自己的配置里的，升级后清一次（server/cli/outside-cleanup.ts）：
       * file 里 at 这张表中 apiKey 字段是面板密钥变量引用（${panelKeyEnv}）的条目是面板写的，删掉；
       * effortFile 的 effortAt 表里以「提供方/」开头的键跟着删
       */
      legacy: z
        .object({
          file: z.string(),
          at: z.string(),
          apiKey: z.string(),
          effortFile: z.string().default(''),
          effortAt: z.string().default(''),
        })
        .optional(),
      /** 清掉面板旧版本写进配置文件的密钥：密钥只走环境变量，配置文件里不留（ADR 0104，以前的「也写进配置文件」开关去掉了） */
      configCleanup: z.array(JsonEdit).default([]),
      /** 改回账号时要还原的配置文件 */
      accountEdits: z.array(JsonEdit).default([]),
      /**
       * 配置文件里每个 provider 都必须带接口地址（Pi 的 models.json：baseUrl 少一个字符都会让整个文件被判为无效，
       * 所有模型都加载不到）。地址为空（用户没填、厂家也没有默认地址）时不写 edits，宁可这一轮不写也不留坏数据。
       */
      requireBaseUrl: z.boolean().default(false),
      /** 协议在这个 CLI 配置里的写法，用 {wire} 引用 */
      wire: z.record(z.string(), z.string()).default({}),
      /**
       * 协议 → 这个 CLI 要的接口地址写法，{baseUrl} 按它填；{root} 是去掉末尾 /v1、/v1beta 的地址。
       * 各家 SDK 自己拼版本路径的方式不同：Anthropic SDK 会再加 /v1/messages（地址带 /v1 就成了 /v1/v1），
       * Pi 的 Anthropic 接口把地址当成已经带版本的。没写的协议原样用设置里的地址
       */
      baseUrl: z.record(z.string(), z.string()).default({}),
      /**
       * 这一轮要思考（带了思考强度、不是 off）时加的参数。Codex 对第三方接口的模型默认不要思考摘要，
       * 用 model_reasoning_summary 打开（旧的 model_supports_reasoning_summaries 新版已不认，会报「ignored」警告）
       */
      thinkArgs: z.array(z.string()).default([]),
      /**
       * 这一轮换到别家供应商时，还要清空的环境变量（`env` 里写的那几个本来就会换掉，不用列）：里面可能带着原来那家的
       * 凭据，或者会让 CLI 不理接口地址、发到别处去
       */
      dropEnv: z.array(z.string()).default([]),
      /**
       * CLI 只认配置里模型条目自己声明的思考强度时（例如 Command Code 的 providers.json），
       * 把模型目录里的强度写回这个位置；不写表示不处理。
       */
      modelEfforts: z
        .object({
          file: z.string(),
          /** 模型条目所在的位置，例如 provider.{provider}.models */
          at: z.string(),
          /** 写进模型条目的键名 */
          key: z.string().default('reasoningEfforts'),
        })
        .optional(),
      /**
       * CLI 只认配置里模型条目自己声明的上下文窗口时（例如 Command Code 的 providers.json、Pi 的 models.json），
       * 把模型目录里的窗口写回这个位置；不写表示不处理。
       */
      modelLimits: z
        .object({
          file: z.string(),
          /** 模型条目所在的位置，例如 provider.{provider}.models */
          at: z.string(),
          /** 写进模型条目的键名 */
          key: z.string().default('contextWindow'),
          /** 最大输出写进哪个键；不写表示这个 CLI 不接受（Command Code 的 maxOutput 只能收窄，写了没意义） */
          maxOutputKey: z.string().optional(),
        })
        .optional(),
      /**
       * CLI 靠模型条目里自己声明的「能接收哪些输入」决定要不要把图片发给模型时（例如 Pi 的 models.json 的
       * input: ["text","image"]，不写就一律按不支持图片处理，图片会被替换成占位文字甚至根本不发），
       * 按模型目录把这一项写回这个位置；不写表示不处理。
       */
      modelInput: z
        .object({
          file: z.string(),
          /** 模型条目所在的位置，例如 providers.{provider}.models */
          at: z.string(),
          /** 写进模型条目的键名，默认 input */
          key: z.string().default('input'),
          /** 支持图片时写进去的完整值，默认 ["text","image"] */
          withImage: z.array(z.string()).default(['text', 'image']),
          /** 不支持图片时写进去的值；不写表示只在支持时写 */
          withoutImage: z.array(z.string()).optional(),
        })
        .optional(),
      /**
       * CLI 只认配置里模型条目自己声明的「能不能调思考强度」时（例如 Pi 的 models.json 的 reasoning），
       * 按模型目录把这一项写回这个位置；不写表示不处理。
       */
      modelReasoning: z
        .object({
          file: z.string(),
          /** 模型条目所在的位置，例如 providers.{provider}.models */
          at: z.string(),
          /** 写进模型条目的键名 */
          key: z.string().default('reasoning'),
          /**
           * 每档强度发给接口的值写进哪个键（Pi 的 thinkingLevelMap）：模型支持的档写成同名值，不支持的写 null。
           * 不写这个表时 Pi 把 xhigh / max 当成不支持、把模型不支持的 minimal 也列出来；不写表示不处理
           */
          levelsKey: z.string().optional(),
          /**
           * 模型目录里没有的模型，再查 CLI 安装包自带的模型数据（内置读法的名字，现在只有 pi-ai：
           * Pi 依赖的 pi-ai 的 dist/providers/data/*.json），按模型名找能不能思考和每档的取值。
           * 不写时目录里没有的模型不动：Pi 把它当成不能思考，Responses、Anthropic 协议下就不请求思考
           */
          known: z.enum(['pi-ai']).optional(),
        })
        .optional(),
      /**
       * API 方式只保留一份接口配置：地址（忽略 /v1）和密钥都一样的旧 provider 删掉，
       * 保留正在用的。不写表示不处理。
       */
      pruneProviders: z
        .object({
          file: z.string(),
          /** provider 对象所在的位置，例如 provider */
          at: z.string(),
          /** provider 里接口地址、密钥的键名 */
          baseUrl: z.string().default('baseUrl'),
          apiKey: z.string().default('apiKey'),
        })
        .optional(),
      /**
       * 写配置前删掉值为空的 baseUrl 键（provider 层和 models 条目层）：Pi 的 models.json
       * 只在 baseUrl 出现时要求至少 1 个字符，一条空地址就让整个文件被判为无效。只删空键，
       * provider、models 和用户配置都保留（内置 provider 本来就可以不给地址）。不写表示不处理。
       */
      dropEmptyBaseUrl: z
        .object({
          file: z.string(),
          /** provider 对象所在的位置，例如 providers */
          at: z.string(),
          /** 接口地址的键名，默认 baseUrl */
          baseUrl: z.string().default('baseUrl'),
        })
        .optional(),
      /**
       * API 方式只保留 API 里配的模型：provider 的 models 对象里旧模型删掉，
       * 保留 API 配置里的那几个。不写表示不处理。
       */
      pruneModels: z
        .object({
          file: z.string(),
          /** models 对象所在的位置，例如 provider.{provider}.models */
          at: z.string(),
        })
        .optional(),
    })
    .optional(),
  /** CLI 自己配置的 API 写在哪，用来识别 */
  apiSources: z.array(ApiSource).default([]),
})
export type CliAuth = z.infer<typeof CliAuth>

/**
 * 面板自己放 CLI 配置的目录（<数据目录>/cli-config）：服务端启动时设。定义里写 {panelDir} 的文件落在这里，
 * 浏览器不写文件，留空
 */
// 模块状态：运行时，服务端读设置的模块加载时设一次（server/settings.ts），重启后重新设
let panelCliDir = ''
export const setPanelCliDir = (dir: string) => {
  panelCliDir = dir
}
/** 定义里的路径是不是面板自己目录里的（不算外写） */
export const inPanelDir = (file: string) => file.startsWith('{panelDir}')
/** 定义里的文件路径填上面板的目录 */
export const panelFile = (file: string) => fillTemplate(file, { panelDir: panelCliDir })

/** Anthropic 协议的密钥放在哪个环境变量里，按 authHeader 选 */
const KEY_ENVS: Record<ApiConfig['authHeader'], string> = {
  'x-api-key': 'ANTHROPIC_API_KEY',
  bearer: 'ANTHROPIC_AUTH_TOKEN',
}

/**
 * 这个 CLI 走供应商时，「发到哪、带谁的密钥」由哪几个环境变量决定（按定义里 API 方式写的算）。
 * 两种密钥变量都算：换到另一家时只盖住其中一个，CLI 会把剩下的那把一起发过去
 */
export function apiEnvNames(auth: CliAuth | undefined): { all: string[]; key: string[] } {
  const names = Object.entries(auth?.api?.env ?? {}).flatMap(([name, value]) =>
    (name === '{keyEnv}' ? Object.values(KEY_ENVS) : [fillTemplate(name, { panelKeyEnv: PANEL_KEY_ENV })]).map(
      (key) => ({ key, secret: value.includes('{apiKey}') }),
    ),
  )
  return { all: names.map((x) => x.key), key: names.filter((x) => x.secret).map((x) => x.key) }
}

/**
 * 填占位：{baseUrl}、{apiKey}、{name}、{id}、{protocol}、{wire}、{keyEnv}（Anthropic 协议按 authHeader 选 ANTHROPIC_API_KEY 或
 * ANTHROPIC_AUTH_TOKEN）；{x|json} 填成 JSON 字符串（带引号，写进 TOML 参数时用）。
 * {baseUrl} 用实际要用的地址：用户填了就用用户的，留空时用厂家按协议给的默认地址（见 apiBaseUrl）。
 * 整个值正好是 {models} 时换成 { 模型: {} } 的对象，正好是 {modelList} 时换成 [{ id: 模型 }] 的数组（Pi 的 models.json）
 */
export function apiVars(
  api: ApiConfig,
  wire: Record<string, string> = {},
  provider = apiProvider(api),
  baseUrls: Record<string, string> = {},
) {
  const baseUrl = apiBaseUrl(api)
  const root = apiBase(baseUrl)
  const rule = baseUrls[api.protocol]
  return {
    baseUrl: rule && baseUrl ? fillTemplate(rule, { root, baseUrl }) : baseUrl,
    root,
    apiKey: api.apiKey,
    name: api.name,
    id: api.id,
    provider,
    protocol: api.protocol,
    wire: wire[api.protocol] ?? api.protocol,
    keyEnv: KEY_ENVS[api.authHeader],
    panelKeyEnv: PANEL_KEY_ENV,
    panelDir: panelCliDir,
  } as Record<string, string>
}

export function fillTemplate(s: string, vars: Record<string, string>) {
  return s.replace(/\{(\w+)(\|json)?\}/g, (m, k: string, json?: string) =>
    k in vars ? (json ? JSON.stringify(vars[k]) : vars[k]) : m,
  )
}

/** 写进 provider 配置时去掉模型 ID 上重复的 provider 前缀 */
export function nativeModelId(model: string, prefix: string) {
  return prefix && model.startsWith(prefix) ? model.slice(prefix.length) : model
}

/** 显示和传给 CLI 的完整模型 ID：没有前缀的补上，已有的不重复 */
export function apiModelList(api: ApiConfig, prefix: string) {
  return api.models.map((m) => (prefix && !m.startsWith(prefix) ? prefix + m : m))
}

/** 这个 CLI 在 API 模式下给模型加的前缀，例如 codeg/ */
export function apiModelPrefix(auth: CliAuth | undefined, api: ApiConfig) {
  const spec = auth?.api
  if (!spec?.modelPrefix) return ''
  return fillTemplate(spec.modelPrefix, apiVars(api, spec.wire, apiProvider(api, spec.defaultProvider)))
}

/**
 * 执行时把旧的、没带 provider 前缀的模型 ID 补上当前 API 的前缀。
 * 已经带前缀的、档位（@high）和不在这个 API 模型列表里的值保持原样。
 */
export function apiModelIdFor(model: string, auth: CliAuth | undefined, api: ApiConfig | undefined) {
  if (!api || !model || model.startsWith('@')) return model
  const prefix = apiModelPrefix(auth, api)
  if (!prefix || model.startsWith(prefix)) return model
  const native = api.models.map((m) => nativeModelId(m, prefix))
  return !native.length || native.includes(model) ? prefix + model : model
}

function fillValue(v: unknown, vars: Record<string, string>, api: ApiConfig, prefix: string): unknown {
  if (typeof v === 'string')
    return v === '{models}'
      ? Object.fromEntries(api.models.map((m) => [nativeModelId(m, prefix), {}]))
      : v === '{modelList}'
        ? api.models.map((m) => ({ id: nativeModelId(m, prefix) }))
        : fillTemplate(v, vars)
  if (Array.isArray(v)) return v.map((x) => fillValue(x, vars, api, prefix))
  if (v && typeof v === 'object')
    return Object.fromEntries(
      Object.entries(v).map(([k, x]) => [fillTemplate(k, vars), fillValue(x, vars, api, prefix)]),
    )
  return v
}

/** 这个 CLI 能不能用这个 API（API 支持的协议里有一种 CLI 能用） */
export const apiFits = (auth: CliAuth | undefined, api: ApiConfig | undefined) => !!cliApiProtocol(auth, api)

/** 填一份配置编辑；没有 API（切回账号）时仍可用最后选用的 API 填 {provider} */
export function fillEdits(edits: JsonEdit[], auth: CliAuth, api?: ApiConfig, lastProvider?: string): JsonEdit[] {
  const spec = auth.api!
  const provider = api ? apiProvider(api, spec.defaultProvider) : lastProvider?.trim() || spec.defaultProvider
  const base: ApiConfig = api ?? {
    id: '',
    name: '',
    provider,
    protocol: 'openai-chat',
    baseUrl: '',
    endpoints: {},
    apiKey: '',
    authHeader: 'x-api-key',
    models: [],
    modelProtocols: {},
    modelMap: {},
    modelEfforts: {},
    maxConcurrent: 0,
  }
  const vars = apiVars(base, spec.wire, provider, spec.baseUrl)
  const prefix = api && spec.modelPrefix ? fillTemplate(spec.modelPrefix, vars) : ''
  return edits.map((e) => ({
    file: fillTemplate(e.file, vars),
    format: e.format,
    merge: e.merge,
    set: fillValue(e.set, vars, base, prefix) as Record<string, unknown>,
    unset: e.unset.map((u) => fillTemplate(u, vars)),
  }))
}

/** 用 API 时要加给 CLI 的环境变量、参数和要改的配置文件 */
export function apiInjection(auth: CliAuth, api: ApiConfig) {
  const spec = auth.api!
  const provider = apiProvider(api, spec.defaultProvider)
  const vars = apiVars(api, spec.wire, provider, spec.baseUrl)
  const prefix = spec.modelPrefix ? fillTemplate(spec.modelPrefix, vars) : ''
  // 接口地址为空（用户没填、厂家也没有默认地址）时不写配置文件：Pi 的 models.json 一条空 baseUrl
  // 就会让整个文件被判为无效，所有模型都加载不到。调用方据此跳过写配置并给出提示
  const missingBaseUrl = spec.requireBaseUrl && !vars.baseUrl
  // 本机的接口（Ollama）不用密钥，但配置里写的是「密钥从 AGENT_PANEL_API_KEY 取」：变量是空的，Pi 和 Codex 不发请求就报没有密钥
  const keyed = !vars.apiKey && localApi(api) ? { ...vars, apiKey: NO_KEY } : vars
  const fill = (edits: JsonEdit[]) =>
    edits.map((e) => ({
      file: fillTemplate(e.file, vars),
      format: e.format,
      merge: e.merge,
      set: fillValue(e.set, vars, api, prefix) as Record<string, unknown>,
      unset: e.unset.map((u) => fillTemplate(u, vars)),
    }))
  return {
    provider,
    modelPrefix: prefix,
    missingBaseUrl,
    env: Object.entries(spec.env)
      .map(([k, v]) => ({ key: fillTemplate(k, vars), value: fillTemplate(v, k === '{panelKeyEnv}' ? keyed : vars) }))
      .filter((e) => e.key && e.value),
    args: spec.args.map((a) => fillTemplate(a, vars)),
    edits: missingBaseUrl ? [] : fill(spec.edits),
    files: Object.entries(spec.files).map(([file, content]) => ({
      path: fillTemplate(file, vars),
      content: fillTemplate(content, vars),
    })),
    configCleanup: fill(spec.configCleanup),
  }
}
