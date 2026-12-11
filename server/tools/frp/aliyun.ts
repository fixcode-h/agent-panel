/**
 * 阿里云安全组自动放行（用户 2026-12-11 定进一期）：用 RAM 子账号的 AccessKey 调 ECS OpenAPI。
 *
 * 不引 SDK：RPC 风格接口的签名（HMAC-SHA1，SignatureVersion 1.0）几十行就够。
 * 流程：按公网 IP 找实例（各地域 DescribeInstances，先试缓存的地域）→ 取第一个安全组 →
 * 读入方向规则，缺的用 AuthorizeSecurityGroup 补上（描述写 agent-panel-frp）。只加不删用户自己的规则。
 *
 * 子账号只要这几个权限（页面上给出策略让用户复制）：DescribeRegions、DescribeInstances、
 * DescribeSecurityGroupAttribute、AuthorizeSecurityGroup、RevokeSecurityGroup。
 */
import { createHmac, randomUUID } from 'node:crypto'
import { t } from '../../../shared/i18n.ts'
import { RULE_DESC, securityRules } from '../../../shared/tools/frp/config.ts'
import type { AliyunApplyResult } from '../../../shared/tools/frp/schema.ts'
import { netFetch } from '../../net.ts'
import { loadConfig, patchConfig, secret } from './store.ts'

const VERSION = '2014-05-26'
const CENTRAL = 'ecs.aliyuncs.com'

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

interface Creds {
  id: string
  secret: string
}

async function call<T>(
  creds: Creds,
  endpoint: string,
  action: string,
  params: Record<string, string> = {},
): Promise<T> {
  const all: Record<string, string> = {
    Format: 'JSON',
    Version: VERSION,
    AccessKeyId: creds.id,
    SignatureMethod: 'HMAC-SHA1',
    SignatureVersion: '1.0',
    SignatureNonce: randomUUID(),
    Timestamp: new Date().toISOString().replace(/\.\d{3}Z$/, 'Z'),
    Action: action,
    ...params,
  }
  const res = await netFetch(`https://${endpoint}/?${signedQuery(all, creds.secret)}`, { timeoutMs: 20_000 })
  const body = (await res.json().catch(() => ({}))) as T & { Code?: string; Message?: string }
  if (!res.ok || body.Code) {
    const code = body.Code ?? `HTTP ${res.status}`
    if (/InvalidAccessKeyId|SignatureDoesNotMatch|IncompleteSignature/i.test(code))
      throw new Error(t('阿里云 AccessKey 不对（{code}）：检查 AccessKey ID 和 Secret', { code }))
    if (/Forbidden|NoPermission/i.test(code))
      throw new Error(t('阿里云子账号没有 {action} 权限（{code}）：按页面上给的策略给它授权', { action, code }))
    throw new Error(t('阿里云接口 {action} 出错：{code} {msg}', { action, code, msg: body.Message ?? '' }))
  }
  return body
}

interface Region {
  RegionId: string
  RegionEndpoint: string
}
interface Instance {
  InstanceId: string
  RegionId: string
  SecurityGroupIds?: { SecurityGroupId?: string[] }
}
interface Permission {
  IpProtocol: string
  PortRange: string
  SourceCidrIp: string
  Policy?: string
  Description?: string
}

async function findInstance(creds: Creds, ip: string, cachedRegion: string) {
  const regions = (await call<{ Regions: { Region: Region[] } }>(creds, CENTRAL, 'DescribeRegions')).Regions.Region
  // 先试上次找到的地域，再试其他
  regions.sort((a, b) => Number(b.RegionId === cachedRegion) - Number(a.RegionId === cachedRegion))
  for (const r of regions) {
    for (const key of ['PublicIpAddresses', 'EipAddresses']) {
      const out = await call<{ Instances: { Instance: Instance[] } }>(creds, r.RegionEndpoint, 'DescribeInstances', {
        RegionId: r.RegionId,
        [key]: JSON.stringify([ip]),
      }).catch(() => null)
      const inst = out?.Instances.Instance[0]
      if (inst) return { region: r, inst }
    }
  }
  return null
}

const portKey = (p: { IpProtocol: string; PortRange: string; SourceCidrIp: string }) =>
  `${p.IpProtocol.toLowerCase()} ${p.PortRange} ${p.SourceCidrIp}`

/** 按当前配置放行安全组：缺的规则补上，已有的不动 */
export async function applyAliyunRules(): Promise<AliyunApplyResult> {
  const c = await loadConfig()
  const creds = { id: c.aliyun.accessKeyId, secret: await secret('aliyunSecret') }
  if (!creds.id || !creds.secret) throw new Error(t('还没填阿里云 AccessKey ID 和 Secret'))
  if (!/^[\d.]+$/.test(c.host)) throw new Error(t('自动放行要用服务器的公网 IP 找实例：「公网 IP 或域名」请填 IP'))
  let { regionId, instanceId, securityGroupId } = c.aliyun
  let endpoint = regionId ? `ecs.${regionId}.aliyuncs.com` : CENTRAL
  if (!instanceId || !securityGroupId) {
    const found = await findInstance(creds, c.host, regionId)
    if (!found) throw new Error(t('这个 AccessKey 名下找不到公网 IP 是 {ip} 的 ECS 实例', { ip: c.host }))
    regionId = found.region.RegionId
    endpoint = found.region.RegionEndpoint
    instanceId = found.inst.InstanceId
    securityGroupId = found.inst.SecurityGroupIds?.SecurityGroupId?.[0] ?? ''
    if (!securityGroupId) throw new Error(t('实例 {id} 没有安全组', { id: instanceId }))
    await patchConfig((x) => (x.aliyun = { ...x.aliyun, regionId, instanceId, securityGroupId }))
  }
  const attr = await call<{ Permissions: { Permission: Permission[] } }>(
    creds,
    endpoint,
    'DescribeSecurityGroupAttribute',
    {
      RegionId: regionId,
      SecurityGroupId: securityGroupId,
      Direction: 'ingress',
    },
  )
  const have = new Set(
    attr.Permissions.Permission.filter((p) => (p.Policy ?? 'Accept').toLowerCase() === 'accept').map(portKey),
  )
  const added: string[] = []
  const existed: string[] = []
  for (const r of securityRules(c)) {
    const label = `${r.protocol.toUpperCase()} ${r.ports} ← ${r.cidr}`
    if (have.has(portKey({ IpProtocol: r.protocol, PortRange: r.portRange, SourceCidrIp: r.cidr }))) {
      existed.push(label)
      continue
    }
    await call(creds, endpoint, 'AuthorizeSecurityGroup', {
      RegionId: regionId,
      SecurityGroupId: securityGroupId,
      IpProtocol: r.protocol,
      PortRange: r.portRange,
      SourceCidrIp: r.cidr,
      Policy: 'accept',
      NicType: 'intranet',
      Description: RULE_DESC,
    })
    added.push(label)
  }
  return { regionId, instanceId, securityGroupId, added, existed }
}
