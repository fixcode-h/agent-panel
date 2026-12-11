/**
 * 阿里云放行（用户 2026-12-11 定进一期）和列服务器（同日加：选阿里云时下拉选 IP）。
 * 调接口走 ./aliyun-api.ts：小工具里填了 AccessKey 用它，否则用「账号授权」里登录的阿里云 CLI。
 *
 * 放行：ECS 云服务器按安全组（读入方向规则，缺的用 AuthorizeSecurityGroup 补上）；
 * 轻量应用服务器没有安全组，用它自己的防火墙（ListFirewallRules / CreateFirewallRule）。只加不删用户自己的规则，
 * 描述 / 备注写 agent-panel-frp。没选过服务器时按公网 IP 找实例（先 ECS 各地域，再轻量）。
 *
 * 子账号要的权限：ecs:DescribeRegions、DescribeInstances、DescribeSecurityGroupAttribute、AuthorizeSecurityGroup；
 * 轻量：swas-open:ListRegions、ListInstances、ListFirewallRules、CreateFirewallRule。
 */
import { t } from '../../../shared/i18n.ts'
import { RULE_DESC, securityRules } from '../../../shared/tools/frp/config.ts'
import type { AliyunApplyResult, AliyunServerKind } from '../../../shared/tools/frp/schema.ts'
import { aliyunApi, type AliyunCall } from './aliyun-api.ts'
import { listAliyunServers } from './aliyun-servers.ts'
import { loadConfig, patchConfig } from './store.ts'

interface Permission {
  IpProtocol: string
  PortRange: string
  SourceCidrIp: string
  Policy?: string
}
interface FirewallRule {
  RuleProtocol: string
  Port: string
  SourceCidrIp?: string
}

const ruleKey = (proto: string, ports: string, cidr: string) =>
  `${proto.toLowerCase()} ${ports.replace('/', '-')} ${cidr || '0.0.0.0/0'}`

/** 按公网 IP 找实例：先看列服务器的结果（ECS 和轻量都有） */
async function findByIp(ip: string) {
  const list = await listAliyunServers(false)
  return list.items.find((s) => s.ip === ip)
}

async function ecsSecurityGroup(call: AliyunCall, region: string, instanceId: string) {
  const out = await call<{ Instances: { Instance: { SecurityGroupIds?: { SecurityGroupId?: string[] } }[] } }>(
    'ecs',
    region,
    'DescribeInstances',
    { InstanceIds: JSON.stringify([instanceId]) },
  )
  return out.Instances.Instance[0]?.SecurityGroupIds?.SecurityGroupId?.[0] ?? ''
}

/** ECS：安全组入方向规则，缺的补上 */
async function applyEcs(call: AliyunCall, region: string, sg: string, rules: ReturnType<typeof securityRules>) {
  const attr = await call<{ Permissions: { Permission: Permission[] } }>(
    'ecs',
    region,
    'DescribeSecurityGroupAttribute',
    {
      SecurityGroupId: sg,
      Direction: 'ingress',
    },
  )
  const have = new Set(
    attr.Permissions.Permission.filter((p) => (p.Policy ?? 'Accept').toLowerCase() === 'accept').map((p) =>
      ruleKey(p.IpProtocol, p.PortRange, p.SourceCidrIp),
    ),
  )
  const added: string[] = []
  const existed: string[] = []
  for (const r of rules) {
    const label = `${r.protocol.toUpperCase()} ${r.ports} ← ${r.cidr}`
    if (have.has(ruleKey(r.protocol, r.portRange, r.cidr))) {
      existed.push(label)
      continue
    }
    await call('ecs', region, 'AuthorizeSecurityGroup', {
      SecurityGroupId: sg,
      IpProtocol: r.protocol,
      PortRange: r.portRange,
      SourceCidrIp: r.cidr,
      Policy: 'accept',
      NicType: 'intranet',
      Description: RULE_DESC,
    })
    added.push(label)
  }
  return { added, existed }
}

/** 轻量应用服务器：防火墙规则，端口写 7000 或 33890/33899，协议 TCP / UDP */
async function applySwas(
  call: AliyunCall,
  region: string,
  instanceId: string,
  rules: ReturnType<typeof securityRules>,
) {
  const out = await call<{ FirewallRules?: FirewallRule[] }>('swas', region, 'ListFirewallRules', {
    InstanceId: instanceId,
    PageSize: '100',
  })
  const have = new Set(
    (out.FirewallRules ?? []).flatMap((f) =>
      // TCP+UDP 的一条两种都算
      f.RuleProtocol.split('+').map((p) => ruleKey(p, f.Port, f.SourceCidrIp ?? '')),
    ),
  )
  const added: string[] = []
  const existed: string[] = []
  for (const r of rules) {
    const label = `${r.protocol.toUpperCase()} ${r.ports} ← ${r.cidr}`
    const port = r.portRange.split('/')[0] === r.portRange.split('/')[1] ? r.portRange.split('/')[0] : r.portRange
    if (have.has(ruleKey(r.protocol, port, r.cidr))) {
      existed.push(label)
      continue
    }
    await call('swas', region, 'CreateFirewallRule', {
      InstanceId: instanceId,
      RuleProtocol: r.protocol.toUpperCase(),
      Port: port,
      SourceCidrIp: r.cidr,
      Remark: RULE_DESC,
    })
    added.push(label)
  }
  return { added, existed }
}

/** 按当前配置放行：缺的规则补上，已有的不动 */
export async function applyAliyunRules(): Promise<AliyunApplyResult> {
  const c = await loadConfig()
  if (!/^[\d.]+$/.test(c.host)) throw new Error(t('自动放行要用服务器的公网 IP 找实例：「公网 IP 或域名」请填 IP'))
  const { call } = await aliyunApi()
  let { regionId, instanceId, securityGroupId, kind } = c.aliyun
  if (!instanceId || !regionId || !kind) {
    const found = await findByIp(c.host)
    if (!found) throw new Error(t('这个阿里云账号下找不到公网 IP 是 {ip} 的云服务器或轻量服务器', { ip: c.host }))
    ;({ regionId, kind } = found)
    instanceId = found.id
    securityGroupId = ''
  }
  const k: AliyunServerKind = kind || 'ecs'
  if (k === 'ecs' && !securityGroupId) {
    securityGroupId = await ecsSecurityGroup(call, regionId, instanceId)
    if (!securityGroupId) throw new Error(t('实例 {id} 没有安全组', { id: instanceId }))
  }
  await patchConfig((x) => (x.aliyun = { ...x.aliyun, regionId, instanceId, securityGroupId, kind: k }))
  const rules = securityRules(c)
  const r =
    k === 'ecs'
      ? await applyEcs(call, regionId, securityGroupId, rules)
      : await applySwas(call, regionId, instanceId, rules)
  return { kind: k, regionId, instanceId, securityGroupId, ...r }
}
