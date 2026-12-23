/**
 * 插件管理的接口契约（写法见 ./define.ts，ADR 0059；服务端 server/plugins/api.ts 的 /plugins/*）：
 * 列表、市场、查更新、三种安装方式的预览和确认、开关和参数、删除、回退。
 * zip 安装是二进制请求体，不走契约（web/src/plugins/api.ts 的 fromZip）；插件自己的接口（/plugins/<id>/api/*）
 * 由插件定，也不在这里。包装（从 GitHub 链接）在 ./plugin-wrap.ts
 */
import { z } from 'zod'
import type { ConfigFinding } from '../config-scan/index.ts'
import type { BrokenPlugin } from '../plugins/broken.ts'
import type { PluginConfig, PluginInfo, PluginManifest, PluginSource } from '../plugins/types.ts'
import type { PluginUpdate } from '../plugins/version.ts'
import { endpoint, shaped } from './define.ts'

/** 列表里的一个插件：清单、动作，加上开没开和参数 */
export interface PluginRow extends PluginInfo {
  enabled: boolean
  config: PluginConfig
}

export interface MarketEntry {
  id: string
  name: string
  version: string
  description: string
  icon: string
  tag?: string
  asset?: string
  path?: string
  homepage?: string
  /** 包装配方：上游仓库 owner/repo，安装走「从 GitHub 包装」（server/plugins/github.ts） */
  wrap?: string
}

/** 插件市场的结果（server/plugins/market-cache.ts） */
export interface MarketResult {
  repo: string
  defaultRepo: string
  /** null：这个仓库没有插件目录，整个仓库当作一个插件 */
  plugins: MarketEntry[] | null
  fetchedAt: string
  /** 这次重读失败的原因（给的是旧缓存） */
  error?: string
  /** 还没从 GitHub 读过（打开页面不自动读，等用户点「刷新」） */
  unchecked?: boolean
}

/** 安装预览：服务端下载、校验好了，等用户确认 */
export interface InstallPreview {
  token: string
  manifest: PluginManifest
  hasCode: boolean
  /** 换掉的那一份；没加载起来的插件也算，它的版本可能读不出来（空）、安装记录可能丢了（没有 source） */
  installed: { version: string; source?: PluginSource } | null
  /** 配置安全扫描的发现（老的服务端没有）；scanScope 是点「这条没问题」时记的范围 */
  scan?: ConfigFinding[]
  scanScope?: string
  /** 要一起装的依赖插件（插件接口 10，老的服务端没有） */
  requires?: { id: string; name: string; min: string; current: string; latest: string }[]
}

/** 删插件时留下来的东西：还被别处用着的工作流、角色 */
export interface KeptItem {
  kind: 'workflow' | 'agent'
  id: string
  name: string
  why: string
}
export interface RemovalPreview {
  workflows: string[]
  agents: string[]
  kept: KeptItem[]
}

const Preview = shaped<InstallPreview>(
  z.looseObject({ token: z.string(), manifest: z.looseObject({ id: z.string() }), hasCode: z.boolean() }),
)
const Kept = z.looseObject({ kept: z.array(z.looseObject({})), skillsKept: z.array(z.string()) })

export const pluginsContract = {
  /** 装着的插件、装着但没加载起来的（带怎么恢复）、最后用的市场仓库 */
  list: endpoint({
    method: 'GET',
    path: '/plugins',
    res: shaped<{ plugins: PluginRow[]; broken: BrokenPlugin[]; market: string }>(
      z.looseObject({
        plugins: z.array(z.looseObject({ manifest: z.looseObject({ id: z.string() }), enabled: z.boolean() })),
        broken: z.array(
          z.looseObject({
            id: z.string(),
            name: z.string(),
            version: z.string(),
            icon: z.string(),
            error: z.string(),
            fix: z.string(),
          }),
        ),
        market: z.string(),
      }),
    ),
  }),
  /** 先给服务端的缓存；查询参数 repo（不传用最后用的市场仓库）、refresh=1（去 GitHub 重读）、cached=1（没缓存也不读） */
  market: endpoint({
    method: 'GET',
    path: '/plugins/market',
    res: shaped<MarketResult>(z.looseObject({ repo: z.string(), defaultRepo: z.string(), fetchedAt: z.string() })),
  }),
  /** 从 GitHub 装的插件和上游比版本；查询参数 refresh=1 */
  updates: endpoint({
    method: 'GET',
    path: '/plugins/updates',
    res: shaped<{ updates: PluginUpdate[]; errors: { repo: string; error: string }[]; checkedAt: string }>(
      z.looseObject({ updates: z.array(z.looseObject({})), errors: z.array(z.looseObject({})), checkedAt: z.string() }),
    ),
  }),
  fromGithub: endpoint({
    method: 'POST',
    path: '/plugins/install/github',
    body: z.object({
      repo: z.string(),
      id: z.string().optional(),
      ref: z.string().optional(),
      path: z.string().optional(),
    }),
    res: Preview,
  }),
  fromDir: endpoint({
    method: 'POST',
    path: '/plugins/install/dir',
    body: z.object({ dir: z.string() }),
    res: Preview,
  }),
  /** 确认安装预览；requires 是还要一起装的依赖插件 */
  confirm: endpoint({
    method: 'POST',
    path: '/plugins/install/confirm',
    body: z.object({ token: z.string() }),
    res: z.looseObject({ ok: z.literal(true), requires: z.array(z.string()).optional() }),
  }),
  /** 开关、改参数；关掉时 removed 是撤下的东西里留下来的 */
  update: endpoint({
    method: 'PUT',
    path: '/plugins/:id',
    body: z.object({
      enabled: z.boolean().optional(),
      config: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])).optional(),
    }),
    res: shaped<{ ok: true; removed: { kept: KeptItem[]; skillsKept: string[] } | null; error: string }>(
      z.looseObject({ ok: z.literal(true), removed: Kept.nullable(), error: z.string() }),
    ),
  }),
  remove: endpoint({
    method: 'DELETE',
    path: '/plugins/:id',
    res: shaped<{ ok: true; kept: KeptItem[]; skillsKept: string[] }>(Kept.extend({ ok: z.literal(true) })),
  }),
  /** 回到更新前的那一版 */
  rollback: endpoint({
    method: 'POST',
    path: '/plugins/:id/rollback',
    body: z.object({}),
    res: z.looseObject({ ok: z.literal(true), error: z.string() }),
  }),
  /** 删之前先看会撤下什么、留下什么 */
  removal: endpoint({
    method: 'GET',
    path: '/plugins/:id/removal',
    res: shaped<RemovalPreview>(
      z.looseObject({ workflows: z.array(z.string()), agents: z.array(z.string()), kept: z.array(z.looseObject({})) }),
    ),
  }),
  /** 插件自己报的状态（内容由插件定） */
  status: endpoint({ method: 'GET', path: '/plugins/:id/status', res: z.record(z.string(), z.unknown()) }),
}
