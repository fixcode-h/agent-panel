/**
 * 预置「两家供应商 + 全局三档」：高档和低档用 DeepSeek，中档用 Kimi。
 * 密钥是占位的；界面检查不联网，页面点出来的问供应商由分片在页面这头截住（stubProviderCalls）。
 * 起标题这类小活是服务端自己去问的，页面这头截不到：地址都指到本机一个没人听的端口（OFFLINE），马上连不上、保留原标题
 */
import { modelRef } from '../../../shared/providers/ref.ts'

export const OFFLINE = { anthropic: 'http://127.0.0.1:9' }

/** 名字要和 shared/cli/api-vendors.ts 里的一样，页面按它认厂家 */
const provider = (id, name, models) => ({
  id,
  name,
  protocol: 'anthropic',
  endpoints: OFFLINE,
  apiKey: 'sk-xxxx',
  models,
})

const PROVIDERS = [
  provider('ds', 'DeepSeek', ['deepseek-v4-pro', 'deepseek-v4-flash']),
  provider('kimi', 'Kimi（月之暗面）', ['kimi-k3', 'kimi-k2.5']),
]

export const seedProviders = (api) =>
  api.call('PATCH', '/settings', {
    apis: PROVIDERS,
    tiers: {
      high: { model: modelRef('ds', 'deepseek-v4-pro') },
      medium: { model: modelRef('kimi', 'kimi-k3') },
      low: { model: modelRef('ds', 'deepseek-v4-flash') },
    },
  })

/** 只加一家、不定三档：要「有一家能挑」、又不想改变默认用谁的检查用 */
export const seedOneProvider = (api) => api.call('PATCH', '/settings', { apis: PROVIDERS.slice(0, 1) })

/** 面板替页面去问供应商的几个接口：读模型列表、试一次、查余额。密钥里带 bad 的当成填错了 */
export async function stubProviderCalls(p, models) {
  await p.route('**/api/accounts/api-models', (route) =>
    route.request().postDataJSON().apiKey.includes('bad')
      ? route.fulfill({ status: 400, json: { error: '接口返回 401：invalid api key' } })
      : route.fulfill({ json: { models } }),
  )
  await p.route('**/api/accounts/api-probe', (route) =>
    route.fulfill({ json: { model: route.request().postDataJSON().model } }),
  )
  await p.route('**/api/accounts/api-balance', (route) =>
    route.fulfill({
      json: { available: true, rows: [{ currency: 'CNY', total: '86.42', granted: '', toppedUp: '86.42' }] },
    }),
  )
}
