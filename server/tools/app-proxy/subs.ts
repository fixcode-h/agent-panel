/** 机场订阅：取内容、读出节点、记用量，每 12 小时自动更新一次。订阅地址里有口令，任何提示和日志都不带它 */
import { ProxyAgent, fetch as proxyFetch } from 'undici'
import { t } from '../../../shared/i18n.ts'
import { isNotice } from '../../../shared/tools/app-proxy/areas.ts'
import type { SubProxy } from '../../../shared/tools/app-proxy/schema.ts'
import { log } from '../../log.ts'
import { netFetch, netReason } from '../../net.ts'
import { checkPort } from './kernel.ts'
import { readSubNodes } from './probe.ts'
import { note } from './state.ts'
import {
  loadConfig,
  newId,
  patchConfig,
  putSecret,
  secret,
  subUrlKey,
  writeNodes,
  writeSubFile,
  type StoredNode,
} from './store.ts'
import { parseUsage, subTitle } from './subscription.ts'

/** 机场按它决定给哪种内容：认得 mihomo 的给 Clash 配置，不认得的给通用的 base64，两种都能读 */
const HEADERS = { 'user-agent': 'clash.meta/1.19.35' }
const MAX = 20 * 1024 * 1024
const EVERY = 12 * 3_600_000

interface Fetched {
  body: string
  usage: SubProxy['usage']
  title: string
}

async function read(r: {
  ok: boolean
  status: number
  headers: { get: (k: string) => string | null }
  text: () => Promise<string>
}) {
  if (!r.ok) throw new Error(t('机场返回 HTTP {n}，地址可能过期了', { n: r.status }))
  const body = await r.text()
  if (body.length > MAX) throw new Error(t('返回的内容太大，不像是订阅'))
  return {
    body,
    usage: parseUsage(r.headers.get('subscription-userinfo')),
    title: subTitle(r.headers.get('profile-title'), r.headers.get('content-disposition')),
  }
}

/** 先照面板平时的方式取；取不到而这个订阅的旧节点还能用时，从旧节点出去再试一次 */
async function fetchSub(url: string, id = ''): Promise<Fetched> {
  try {
    return await read(await netFetch(url, { headers: HEADERS, timeoutMs: 20_000 }))
  } catch (e) {
    const port = id ? checkPort(id) : undefined
    if (port) {
      const dispatcher = new ProxyAgent(`http://127.0.0.1:${port}`)
      const again = await proxyFetch(url, { dispatcher, headers: HEADERS, signal: AbortSignal.timeout(20_000) })
        .then(read)
        .catch(() => null)
      void dispatcher.close().catch(() => {})
      if (again) return again
    }
    // 原始报错里可能带着整个地址
    const why = netReason(e).replaceAll(url, new URL(url).host)
    throw new Error(t('没取到订阅：{why}', { why }))
  }
}

function checkUrl(url: string) {
  let u: URL
  try {
    u = new URL(url)
  } catch {
    // 不是地址
    throw new Error(t('这不是一个订阅地址，要以 http:// 或 https:// 开头'))
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error(t('订阅地址要以 http:// 或 https:// 开头'))
  return u
}

async function save(id: string, f: Fetched): Promise<StoredNode[]> {
  const nodes = await readSubNodes(f.body)
  if (!nodes.some((n) => !isNotice(n.name))) throw new Error(t('订阅里没有能用的节点，可能到期或流量用完了'))
  await writeSubFile(id, f.body)
  await writeNodes(id, nodes)
  return nodes
}

/** 加一个订阅；第一个代理自动当统一出口 */
export async function addSub(url: string, name: string) {
  const u = checkUrl(url)
  const id = newId()
  const f = await fetchSub(url)
  const nodes = await save(id, f)
  await putSecret(subUrlKey(id), url)
  await patchConfig((c) => {
    c.proxies.push({
      kind: 'sub',
      id,
      name: name || f.title || u.hostname,
      enabled: true,
      mode: 'auto',
      areas: [],
      node: '',
      autoNext: true,
      updatedAt: Date.now(),
      usage: f.usage,
      udp: '',
    })
    c.exit ||= id
  })
  log.info('app-proxy', '加了订阅', { nodes: nodes.length })
  return id
}

/** 重新取一次；url 给了就换成新地址（取成了才换）。失败时旧节点照用 */
export async function updateSub(id: string, url = '') {
  if (url) checkUrl(url)
  const from = url || (await secret(subUrlKey(id)))
  if (!from) throw new Error(t('订阅地址丢了，重新填一次'))
  const f = await fetchSub(from, id)
  const nodes = await save(id, f)
  if (url) await putSecret(subUrlKey(id), url)
  await patchConfig((c) => {
    const p = c.proxies.find((x) => x.id === id)
    if (p?.kind !== 'sub') return
    p.updatedAt = Date.now()
    p.usage = f.usage
  })
  return nodes.length
}

/** 到点的订阅更新一遍；更新了几个。失败的记一条，下一轮（一小时后）再试 */
// 模块状态：会话，每个订阅上次自动更新失败的时间
const failedAt = new Map<string, number>()
export async function updateDueSubs(now = Date.now()) {
  const { proxies } = await loadConfig()
  let n = 0
  for (const p of proxies) {
    if (p.kind !== 'sub' || !p.enabled || now - p.updatedAt < EVERY) continue
    if (now - (failedAt.get(p.id) ?? 0) < 3_600_000) continue
    try {
      await updateSub(p.id)
      failedAt.delete(p.id)
      n++
    } catch (e) {
      if (!failedAt.has(p.id))
        note('idle', t('订阅没更新成，先用旧的节点：{why}', { why: (e as Error).message }), [p.id])
      failedAt.set(p.id, now)
    }
  }
  return n
}
