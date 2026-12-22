/** 从某个本机 http 入口出去，看网站看到的是哪个 IP、在哪里 */
import { ProxyAgent, fetch as proxyFetch } from 'undici'
import { t } from '../../../shared/i18n.ts'
import type { ExitInfo } from '../../../shared/tools/app-proxy/schema.ts'
import { IP_URL } from './test-urls.ts'

const UA = 'curl/8.9.0' // 只要纯文本 / JSON，不要网页

async function get(port: number, url: string, timeoutMs: number) {
  const dispatcher = new ProxyAgent(`http://127.0.0.1:${port}`)
  try {
    const r = await proxyFetch(url, {
      dispatcher,
      headers: { 'user-agent': UA },
      signal: AbortSignal.timeout(timeoutMs),
    })
    if (!r.ok) throw new Error(`HTTP ${r.status}`)
    return await r.text()
  } finally {
    // 每次用新的连接：核对的是现在这条链路，不是连接池里的旧连接
    void dispatcher.close().catch(() => {})
  }
}

type Source = (port: number, timeoutMs: number) => Promise<Omit<ExitInfo, 'at'>>

/** 先问带城市的，限流或打不开时换 Cloudflare（只有国家） */
// 模块状态：常量，加载后不改
const SOURCES: Source[] = [
  async (port, ms) => {
    const j = JSON.parse(await get(port, IP_URL, ms)) as Record<string, string>
    return { ip: j.ip ?? '', country: j.country ?? '', city: j.city ?? '' }
  },
  async (port, ms) => {
    const s = await get(port, 'https://www.cloudflare.com/cdn-cgi/trace', ms)
    const of = (k: string) => new RegExp(`^${k}=(.+)$`, 'm').exec(s)?.[1]?.trim() ?? ''
    return { ip: of('ip'), country: of('loc'), city: '' }
  },
]

/** 查不到时抛最后一个错误 */
export async function exitInfo(port: number, timeoutMs = 10_000): Promise<ExitInfo & { ms: number }> {
  let last: Error = new Error(t('没查到出口 IP'))
  for (const s of SOURCES) {
    const at = Date.now()
    try {
      const r = await s(port, timeoutMs)
      if (r.ip) return { ...r, at: Date.now(), ms: Date.now() - at }
    } catch (e) {
      last = e as Error
    }
  }
  throw last
}
