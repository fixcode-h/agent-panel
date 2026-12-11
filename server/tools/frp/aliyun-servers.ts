/**
 * 列出阿里云账号下的服务器（ECS 云服务器 + 轻量应用服务器）和公网 IP，给「公网 IP」下拉选（用户 2026-12-11）。
 *
 * ECS：DescribeRegions 拿全部地域，每个地域 DescribeInstances（并发几个），只留有公网 IP 或 EIP 的。
 * 轻量：ListInstances 每个账号每分钟只能调 10 次，地域又有二十来个，所以先查常用的 8 个（上次选过的地域排最前），
 * 其余地域写进 notes，用户可以直接填 IP。结果缓存 5 分钟，「刷新」才重查。
 */
import { t } from '../../../shared/i18n.ts'
import type { AliyunServer, AliyunServerList } from '../../../shared/tools/frp/schema.ts'
import { aliyunApi, type AliyunCall } from './aliyun-api.ts'
import { loadConfig } from './store.ts'

const CACHE_MS = 5 * 60_000
// 模块状态：缓存，丢了重查（5 分钟内重复打开下拉不重复调接口）
let cache: { at: number; list: AliyunServerList } | undefined

/** 轻量先查的地域：国内常用的在前 */
const SWAS_FIRST = [
  'cn-hangzhou',
  'cn-shanghai',
  'cn-beijing',
  'cn-shenzhen',
  'cn-hongkong',
  'cn-qingdao',
  'cn-zhangjiakou',
  'cn-chengdu',
]
const SWAS_MAX = 8

/** 并发跑，一次最多 n 个 */
async function pool<T, R>(items: T[], n: number, fn: (x: T) => Promise<R>): Promise<R[]> {
  const out: R[] = []
  let i = 0
  await Promise.all(
    Array.from({ length: Math.min(n, items.length) }, async () => {
      while (i < items.length) {
        const k = i++
        out[k] = await fn(items[k])
      }
    }),
  )
  return out
}

interface EcsInstance {
  InstanceId: string
  InstanceName?: string
  RegionId: string
  Status?: string
  PublicIpAddress?: { IpAddress?: string[] }
  EipAddress?: { IpAddress?: string }
}
interface SwasInstance {
  InstanceId: string
  InstanceName?: string
  RegionId?: string
  Status?: string
  PublicIpAddress?: string
}

/** 回包 → 列表项（导出给单测，用文档里的回包样子核对） */
export function ecsServers(list: EcsInstance[]): AliyunServer[] {
  return list.flatMap((x) => {
    const ip = x.EipAddress?.IpAddress || x.PublicIpAddress?.IpAddress?.[0] || ''
    return ip
      ? [
          {
            kind: 'ecs' as const,
            id: x.InstanceId,
            name: x.InstanceName ?? '',
            ip,
            regionId: x.RegionId,
            status: x.Status ?? '',
          },
        ]
      : []
  })
}
export function swasServers(list: SwasInstance[], region: string): AliyunServer[] {
  return list.flatMap((x) =>
    x.PublicIpAddress
      ? [
          {
            kind: 'swas' as const,
            id: x.InstanceId,
            name: x.InstanceName ?? '',
            ip: x.PublicIpAddress,
            regionId: x.RegionId || region,
            status: x.Status ?? '',
          },
        ]
      : [],
  )
}

async function ecsAll(call: AliyunCall, notes: string[]) {
  const regions = (await call<{ Regions: { Region: { RegionId: string }[] } }>('ecs', '', 'DescribeRegions')).Regions
    .Region
  const per = await pool(regions, 6, async (r) => {
    try {
      const out = await call<{ Instances: { Instance: EcsInstance[] } }>('ecs', r.RegionId, 'DescribeInstances', {
        PageSize: '100',
      })
      return ecsServers(out.Instances.Instance)
    } catch (e) {
      notes.push(t('ECS {region}：{msg}', { region: r.RegionId, msg: (e as Error).message }))
      return []
    }
  })
  return per.flat()
}

async function swasAll(call: AliyunCall, notes: string[], preferred: string) {
  let regions: string[]
  try {
    const out = await call<{ Regions?: { RegionId: string }[] }>('swas', 'cn-hangzhou', 'ListRegions')
    regions = (out.Regions ?? []).map((r) => r.RegionId)
  } catch (e) {
    notes.push(t('轻量应用服务器：{msg}', { msg: (e as Error).message }))
    return []
  }
  const rank = (r: string) => (r === preferred ? -1 : SWAS_FIRST.includes(r) ? SWAS_FIRST.indexOf(r) : 99)
  regions.sort((a, b) => rank(a) - rank(b))
  const now = regions.slice(0, SWAS_MAX)
  const rest = regions.slice(SWAS_MAX)
  if (rest.length)
    notes.push(
      t('轻量应用服务器的接口每分钟只能调 10 次，只查了 {regions}；在别的地域的请直接填 IP', {
        regions: now.join('、'),
      }),
    )
  const per = await pool(now, 4, async (r) => {
    try {
      const out = await call<{ Instances?: SwasInstance[] }>('swas', r, 'ListInstances', { PageSize: '100' })
      return swasServers(out.Instances ?? [], r)
    } catch (e) {
      notes.push(t('轻量 {region}：{msg}', { region: r, msg: (e as Error).message }))
      return []
    }
  })
  return per.flat()
}

/** 账号下的服务器；refresh 时不用缓存 */
export async function listAliyunServers(refresh: boolean): Promise<AliyunServerList> {
  if (!refresh && cache && Date.now() - cache.at < CACHE_MS) return cache.list
  const c = await loadConfig()
  const { call, via } = await aliyunApi()
  const notes: string[] = []
  // ECS 的地域列表都拿不到（没登录、没权限）就直接报错；单个地域出错只记进 notes
  const [ecs, swas] = await Promise.all([ecsAll(call, notes), swasAll(call, notes, c.aliyun.regionId)])
  const list: AliyunServerList = { items: [...ecs, ...swas], via, notes }
  cache = { at: Date.now(), list }
  return list
}

/** 换了 AccessKey、重新登录后马上重查 */
export const clearAliyunServers = () => {
  cache = undefined
}
