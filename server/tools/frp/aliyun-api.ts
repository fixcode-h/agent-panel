/**
 * 调阿里云 OpenAPI 的两条路（「远程桌面（frp）」用）：
 * - AccessKey：用户在小工具里填的 RAM 子账号 AccessKey，自己签名（RPC 风格，HMAC-SHA1，SignatureVersion 1.0）；
 * - 阿里云 CLI：「账号授权」里登录过的 aliyun（浏览器 OAuth 或 AccessKey，用户 2026-12-11 要加），
 *   面板跑 `aliyun <产品> <接口> --region <地域> --参数 值`，凭据留在 CLI 自己的配置里，面板不经手。
 * 「账号授权」里登录了 CLI 就用 CLI（用户 2026-12-22：CLI 登录了就不该再要 AccessKey）；没登录再用填过的 AccessKey；
 * 都没有时报错说清楚去哪里配。
 */
import { createHmac, randomUUID } from 'node:crypto'
import { stripAnsi } from '../../../shared/ansi.ts'
import { t } from '../../../shared/i18n.ts'
import { netFetch } from '../../net.ts'
import { runIntegration } from '../../integrations.ts'
import { aliyunCliState } from './state.ts'
import { loadConfig, secret } from './store.ts'

/** 用到的两个产品：ECS 云服务器、轻量应用服务器 */
export type AliyunProduct = 'ecs' | 'swas'
const PRODUCTS: Record<AliyunProduct, { version: string; host: (region: string) => string; cli: string }> = {
  ecs: { version: '2014-05-26', host: (r) => (r ? `ecs.${r}.aliyuncs.com` : 'ecs.aliyuncs.com'), cli: 'ecs' },
  swas: { version: '2020-06-01', host: (r) => `swas.${r || 'cn-hangzhou'}.aliyuncs.com`, cli: 'swas-open' },
}

/** 阿里云要求的百分号编码：在 encodeURIComponent 基础上再编 !'()*，空格是 %20 */
export const pctEncode = (s: string) =>
  encodeURIComponent(s).replace(/[!'()*]/g, (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`)

/** 签好名的查询串（导出给单测核对签名算法） */
export function signedQuery(params: Record<string, string>, secretKey: string) {
  const canon = Object.keys(params)
    .sort()
    .map((k) => `${pctEncode(k)}=${pctEncode(params[k])}`)
    .join('&')
  const toSign = `GET&${pctEncode('/')}&${pctEncode(canon)}`
  const sig = createHmac('sha1', `${secretKey}&`).update(toSign).digest('base64')
  return `Signature=${pctEncode(sig)}&${canon}`
}

/** 错误码 → 给人看的一句话（两条路共用） */
function apiError(action: string, code: string, msg: string) {
  if (/InvalidAccessKeyId|SignatureDoesNotMatch|IncompleteSignature/i.test(code))
    return new Error(t('阿里云 AccessKey 不对（{code}）：检查 AccessKey ID 和 Secret', { code }))
  if (/Forbidden|NoPermission/i.test(code))
    return new Error(t('阿里云子账号没有 {action} 权限（{code}）：按页面上给的策略给它授权', { action, code }))
  if (/Throttling/i.test(code))
    return new Error(t('阿里云接口 {action} 调得太快被限流了（{code}），过一分钟再试', { action, code }))
  return new Error(t('阿里云接口 {action} 出错：{code} {msg}', { action, code, msg }))
}

/** 一次调用：产品、地域、接口名、参数 → 回包 JSON */
export type AliyunCall = <T>(
  product: AliyunProduct,
  region: string,
  action: string,
  params?: Record<string, string>,
) => Promise<T>

function viaAccessKey(id: string, secretKey: string): AliyunCall {
  return async <T>(product: AliyunProduct, region: string, action: string, params: Record<string, string> = {}) => {
    const p = PRODUCTS[product]
    const all: Record<string, string> = {
      Format: 'JSON',
      Version: p.version,
      AccessKeyId: id,
      SignatureMethod: 'HMAC-SHA1',
      SignatureVersion: '1.0',
      SignatureNonce: randomUUID(),
      Timestamp: new Date().toISOString().replace(/\.\d{3}Z$/, 'Z'),
      Action: action,
      ...(region && { RegionId: region }),
      ...params,
    }
    const res = await netFetch(`https://${p.host(region)}/?${signedQuery(all, secretKey)}`, { timeoutMs: 20_000 })
    const body = (await res.json().catch(() => ({}))) as T & { Code?: string; Message?: string }
    if (!res.ok || body.Code) throw apiError(action, body.Code ?? `HTTP ${res.status}`, body.Message ?? '')
    return body
  }
}

/** CLI 出错时的输出里认错误码：ERROR: SDK.ServerError … Code: Throttling.User … */
export function cliErrorCode(out: string) {
  return (
    out.match(/(?:ErrorCode|Code)["']?\s*[:=]\s*["']?([A-Za-z][\w.]+)/)?.[1] ??
    out.match(/\b(Throttling[\w.]*)/)?.[1] ??
    ''
  )
}

/** CLI 的参数：`aliyun ecs DescribeInstances --region cn-hangzhou --RegionId cn-hangzhou --PageSize 100` */
export function cliArgs(product: AliyunProduct, region: string, action: string, params: Record<string, string>) {
  const args = [PRODUCTS[product].cli, action]
  if (region) args.push('--region', region, '--RegionId', region)
  for (const [k, v] of Object.entries(params)) args.push(`--${k}`, v)
  return args
}

const viaCli: AliyunCall = async <T>(
  product: AliyunProduct,
  region: string,
  action: string,
  params: Record<string, string> = {},
) => {
  const r = await runIntegration('aliyun', cliArgs(product, region, action, params), 30_000)
  if (!r) throw new Error(t('阿里云 CLI 没有登录：去「设置 · 账号授权」登录阿里云，或在小工具里填 AccessKey'))
  if (r.spawnError) throw new Error(r.spawnError)
  if (r.code === 0) {
    try {
      return JSON.parse(r.stdout) as T
    } catch {
      throw new Error(t('阿里云 CLI 的输出不是 JSON：{out}', { out: r.stdout.slice(0, 200) }))
    }
  }
  // CLI 的报错带颜色控制符（\x1b[1;31m），去掉再给人看
  const out = stripAnsi(`${r.stdout}\n${r.stderr}`)
  throw apiError(
    action,
    cliErrorCode(out) || t('退出码 {code}', { code: String(r.code) }),
    out.trim().split('\n').slice(-2).join(' ').slice(0, 300),
  )
}

/** 挑一条路：CLI 登录着用 CLI；否则填了 AccessKey 用它；都没有时走 CLI，调用时报「没有登录」 */
export async function aliyunApi(): Promise<{ call: AliyunCall; via: 'accessKey' | 'cli' }> {
  if ((await aliyunCliState()).authed) return { call: viaCli, via: 'cli' }
  const c = await loadConfig()
  const key = await secret('aliyunSecret')
  if (c.aliyun.accessKeyId && key) return { call: viaAccessKey(c.aliyun.accessKeyId, key), via: 'accessKey' }
  return { call: viaCli, via: 'cli' }
}
