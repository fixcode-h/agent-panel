import type { ApiConfig, ApiProtocol } from '../accounts.ts'
import { t } from '../i18n.ts'

/**
 * 常见的大模型厂家：API 配置的名称可以从这里选，选了接口地址就跟着厂家的协议走
 * （厂家地址只作为输入框的提示，用户自己填了就用自己的）。urls 按协议给地址，第一个是厂家默认的协议；
 * 只列厂家官方文档里写明的兼容接口。
 */
export interface ApiVendor {
  name: string
  /** 写进 CLI 配置的 provider 名 */
  provider: string
  urls: Partial<Record<ApiProtocol, string>>
  /**
   * 能查账户余额的厂家才有：余额接口（GET，Authorization: Bearer 密钥）。
   * 没有这个字段表示这个厂家没有公开的余额接口，界面上说明它不支持余额查询
   */
  balance?: { url: string }
  /**
   * 厂家的兼容接口不提供列模型（如 DeepSeek 的 /anthropic/v1/models 回 404）时，改用这个
   * OpenAI 风格的列模型接口（GET，Authorization: Bearer 密钥）。只在用的是厂家默认地址时生效，
   * 用户自己填了地址就照用户的地址列
   */
  models?: { url: string }
  /**
   * 不思考时请求体里加什么（各协议的写法不一样）。只登记官方文档写明这家所有模型都收的：
   * 智谱、通义有的模型传了「关闭思考」会直接报错（2026-12 核对），不能写在厂家上，不写就用模型自己的默认
   */
  noThink?: Partial<Record<ApiProtocol, Record<string, unknown>>>
}

export const API_VENDORS: ApiVendor[] = [
  { name: 'Anthropic', provider: 'anthropic', urls: { anthropic: 'https://api.anthropic.com' } },
  {
    name: 'OpenAI',
    provider: 'openai',
    urls: { 'openai-responses': 'https://api.openai.com/v1', 'openai-chat': 'https://api.openai.com/v1' },
  },
  {
    name: 'DeepSeek',
    provider: 'deepseek',
    urls: { 'openai-chat': 'https://api.deepseek.com/v1', anthropic: 'https://api.deepseek.com/anthropic' },
    balance: { url: 'https://api.deepseek.com/user/balance' },
    models: { url: 'https://api.deepseek.com/models' },
    // https://api-docs.deepseek.com/guides/thinking_mode（2026-12-25 核对，V4 Pro 和 Flash 都收）
    noThink: {
      'openai-chat': { thinking: { type: 'disabled' } },
      anthropic: { thinking: { type: 'disabled' } },
      'openai-responses': { reasoning: { effort: 'none' } },
    },
  },
  {
    name: t('Kimi（月之暗面）'),
    provider: 'moonshot',
    urls: { 'openai-chat': 'https://api.moonshot.cn/v1', anthropic: 'https://api.moonshot.cn/anthropic' },
  },
  {
    name: t('智谱 GLM'),
    provider: 'zhipu',
    urls: {
      'openai-chat': 'https://open.bigmodel.cn/api/paas/v4',
      anthropic: 'https://open.bigmodel.cn/api/anthropic',
    },
  },
  {
    name: t('通义千问（阿里云百炼）'),
    provider: 'dashscope',
    urls: {
      'openai-chat': 'https://dashscope.aliyuncs.com/compatible-mode/v1',
      anthropic: 'https://dashscope.aliyuncs.com/apps/anthropic',
    },
  },
  {
    name: 'MiniMax',
    provider: 'minimax',
    urls: { 'openai-chat': 'https://api.minimaxi.com/v1', anthropic: 'https://api.minimaxi.com/anthropic' },
  },
  {
    // 品牌名不翻译；Anthropic 协议的地址不带 /v1（官方网关就是根地址）
    name: 'OpenDesign',
    provider: 'opendesign',
    urls: { 'openai-chat': 'https://amr-link.open-design.ai/v1', anthropic: 'https://amr-link.open-design.ai' },
  },
  {
    name: t('豆包（火山方舟）'),
    provider: 'volcengine',
    urls: { 'openai-chat': 'https://ark.cn-beijing.volces.com/api/v3' },
  },
  { name: t('腾讯混元'), provider: 'hunyuan', urls: { 'openai-chat': 'https://api.hunyuan.cloud.tencent.com/v1' } },
  { name: t('百度千帆'), provider: 'qianfan', urls: { 'openai-chat': 'https://qianfan.baidubce.com/v2' } },
  { name: t('硅基流动'), provider: 'siliconflow', urls: { 'openai-chat': 'https://api.siliconflow.cn/v1' } },
  { name: 'OpenRouter', provider: 'openrouter', urls: { 'openai-chat': 'https://openrouter.ai/api/v1' } },
  { name: 'xAI Grok', provider: 'xai', urls: { 'openai-chat': 'https://api.x.ai/v1' } },
  { name: 'Mistral', provider: 'mistral', urls: { 'openai-chat': 'https://api.mistral.ai/v1' } },
  { name: 'Groq', provider: 'groq', urls: { 'openai-chat': 'https://api.groq.com/openai/v1' } },
  { name: t('Ollama（本机）'), provider: 'ollama', urls: { 'openai-chat': 'http://localhost:11434/v1' } },
]

export const findVendor = (name: string) => API_VENDORS.find((v) => v.name === name.trim())

/** 选厂家后用哪个协议和地址：当前协议它支持就保留，不支持就换成厂家默认的 */
export function vendorEndpoint(v: ApiVendor, protocol: ApiProtocol): { protocol: ApiProtocol; baseUrl: string } {
  if (v.urls[protocol]) return { protocol, baseUrl: v.urls[protocol]! }
  const [p, url] = Object.entries(v.urls)[0] as [ApiProtocol, string]
  return { protocol: p, baseUrl: url }
}

/**
 * 实际要用的接口地址：用户自己填了就用用户的，留空时用厂家按协议给的默认地址。
 * 界面上厂家地址只是输入框的灰字提示，请求、探测和写进 CLI 配置都按这里算，
 * 免得出现「输入框空着、请求却打了厂家地址」这种看不出来的状态
 */
export function apiBaseUrl(api: Pick<ApiConfig, 'protocol' | 'baseUrl'> & { name?: string }): string {
  const own = api.baseUrl.trim()
  if (own) return own
  return (api.name && findVendor(api.name)?.urls[api.protocol]) ?? ''
}

/**
 * 让模型不思考要在请求体里加的字段；厂家没登记、或者用户把地址改成了别处（中转、自建网关）时是空的：
 * 不认识的字段有的网关会直接报 400，宁可让它照常想
 */
export function noThinkBody(api: Parameters<typeof apiBaseUrl>[0]): Record<string, unknown> {
  const v = api.name ? findVendor(api.name) : undefined
  const host = (u: string) => u.toLowerCase().split('/')[2] ?? ''
  const at = host(apiBaseUrl(api))
  if (!v?.noThink || !at || !Object.values(v.urls).some((u) => host(u) === at)) return {}
  return v.noThink[api.protocol] ?? {}
}

/** 接口就在本机（Ollama、LM Studio）：多半不用密钥，没填也让用 */
export const localApi = (api: Parameters<typeof apiBaseUrl>[0]) =>
  /^https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?(?:\/|$)/i.test(apiBaseUrl(api))

/** 还没填密钥、又一定要填 */
export const missingKey = (api: Parameters<typeof apiBaseUrl>[0] & { apiKey: string }) =>
  !api.apiKey.trim() && !localApi(api)

/** 这个地址是不是内置厂家给的：旧版本把厂家地址写进了真实值，切换厂家或协议时据此清掉 */
export function isVendorUrl(url: string): boolean {
  const u = url.trim()
  return !!u && API_VENDORS.some((v) => Object.values(v.urls).includes(u))
}

/** 查余额的接口地址：厂家定义里没有 balance 时为空，表示这个厂家不支持余额查询 */
export const apiBalanceUrl = (api: Pick<ApiConfig, 'name'>) => findVendor(api.name)?.balance?.url ?? ''

/** Anthropic 接口要求的版本头，列模型和发消息两处都用它 */
export const ANTHROPIC_VERSION = '2023-06-01'

/**
 * 列模型的请求地址和认证头：Anthropic 协议是 /v1/models（地址自带 /v1 时不重复）加版本头，OpenAI 两种协议是 /models。
 * 厂家的兼容接口没有列模型（DeepSeek 的 Anthropic 接口回 404）时，走厂家定义的列模型接口（Bearer）。
 * base 是去掉末尾斜杠后实际要用的地址
 */
export function apiModelsRequest(
  api: Pick<ApiConfig, 'protocol' | 'baseUrl' | 'apiKey' | 'authHeader'> & { name?: string },
  base: string,
): { url: string; headers: Record<string, string> } {
  const vendorUrl = apiVendorModelsUrl(api)
  if (api.protocol !== 'anthropic' || vendorUrl)
    return { url: vendorUrl || `${base}/models`, headers: { authorization: `Bearer ${api.apiKey}` } }
  return {
    url: `${base}${/\/v1$/.test(base) ? '' : '/v1'}/models?limit=1000`,
    headers: {
      'anthropic-version': ANTHROPIC_VERSION,
      ...(api.authHeader === 'bearer' ? { authorization: `Bearer ${api.apiKey}` } : { 'x-api-key': api.apiKey }),
    },
  }
}

/**
 * 厂家给的列模型接口：当前地址就是厂家按协议给的默认地址、且厂家定义了 models 时才有，否则为空，
 * 按协议在接口地址后面拼的照旧。
 */
export function apiVendorModelsUrl(api: Pick<ApiConfig, 'protocol' | 'baseUrl'> & { name?: string }): string {
  const v = api.name ? findVendor(api.name) : undefined
  if (!v?.models) return ''
  return apiBaseUrl(api).replace(/\/+$/, '') === v.urls[api.protocol] ? v.models.url : ''
}
