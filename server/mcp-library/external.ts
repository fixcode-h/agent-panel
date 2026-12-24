import { Hono } from 'hono'
import type { McpServer } from '../../shared/library.ts'
import { toolItemId } from '../../shared/mounts/items.ts'
import { pluginById } from '../../shared/plugins/index.ts'
import { sameServer } from '../../shared/mcp-library/inject.ts'
import { genericInstall, manualInstall, type ManualInstall } from '../../shared/mcp-library/manual.ts'
import type { ExternalMcpView } from '../../shared/mcp-library/external.ts'
import { t } from '../../shared/i18n.ts'
import { cliMcpFile, mcpManagedClis, putCliServer, readCliServers } from '../mcp-store.ts'
import { readLedger } from '../mounts/ledger.ts'
import { removeCliMcp } from './cli-entry.ts'

/**
 * 面板外的 Agent 用插件 MCP 的登记处（接口 + 注册表，ADR 0098，用户 2026-12-06「MCP 页提供手动安装」）：
 * 插件（GPT 生图）把「给一个接入方发凭据、撤销凭据」交给这里，设置 →「MCP」的插件页按它统一给出
 * 一键装进各 CLI、手动安装（命令 / 配置片段）、接入方列表和撤销；写哪个 CLI 的哪个文件全按 CLI 定义走。
 * 登记是进程内的：插件 activate 时 register，stop 时调返回的函数撤掉。
 *
 * 能用「挂载到 Agent」接的 CLI（定义里有 mount，ADR 0113）不再一键接入：挂载页勾上这一组工具时由
 * server/mounts/items/plugin-tools.ts 从这里取条目，凭据也从这里发、从这里作废。
 */
export interface ExternalMcpClient {
  id: string
  name: string
  /** 一键装进了哪些 CLI */
  clis: string[]
  createdAt?: number
  lastUsedAt?: number
  /** 现在连着 */
  online?: boolean
  /** 正在跑的任务数 */
  running?: number
}

export interface ExternalMcpProvider {
  /** 和 MCP 目录的来源 id 一致，例如 plugin:gpt-image */
  source: string
  /** 写进 CLI 配置的条目名 */
  name: string
  clients(): ExternalMcpClient[]
  /** 发一个新凭据；clis 是要一键装进的 CLI（手动安装时为空） */
  issue(name: string, clis: string[]): ExternalMcpClient
  /** 这个接入方的条目（stdio，凭据在 env 里）；撤销了的返回 undefined */
  server(id: string): McpServer | undefined
  /** 记下一键装进了哪些 CLI */
  setClis(id: string, clis: string[]): void
  /** 撤销：凭据马上失效、它的任务取消；返回撤销前的记录 */
  revoke(id: string): ExternalMcpClient | undefined
}

// 模块状态：运行时，插件 activate 时登记、stop 时撤掉；面板重启后插件重新登记
const providers = new Map<string, ExternalMcpProvider>()
/** 插件没跑起来时要作废的凭据（来源 → 接入方 id）：凭据存在插件自己那里，等它登记时补做 */
// 模块状态：排队，补做之前面板重启就丢了，那份凭据还列在「接入方」里，用户能自己撤
const revokeLater = new Map<string, Set<string>>()
const watchers = new Set<(source: string) => void>() // 模块状态：接线，加载时登记的回调

export function registerExternalMcp(p: ExternalMcpProvider) {
  providers.set(p.source, p)
  for (const id of revokeLater.get(p.source) ?? []) p.revoke(id)
  revokeLater.delete(p.source)
  for (const fn of watchers) fn(p.source)
  return () => {
    if (providers.get(p.source) === p) providers.delete(p.source)
  }
}

/** 有插件登记了入口时回调：插件加载比启动时生成挂载目录晚，挂载那边靠它补上 */
export function onExternalMcp(fn: (source: string) => void) {
  watchers.add(fn)
  return () => {
    watchers.delete(fn)
  }
}

/** 这个来源写进配置的条目名；没登记（插件没跑起来、太旧）为空 */
export const externalEntryName = (source: string) => providers.get(source)?.name

/**
 * 给挂载用的条目：带着上次的凭据来就接着用它（ChatGPT 对话、任务和保存目录都跟着凭据走，换一个就找不回来），
 * 没有或已经被撤销的发一个新的。没登记时返回 undefined。
 * peek 只看不发（页面预览）：凭据已经失效也返回 undefined——发了没人记账，每看一次页面就多一个作废不掉的
 */
export function externalServer(source: string, a: { name: string; client?: string; peek?: boolean }) {
  const p = providers.get(source)
  if (!p) return undefined
  const kept = a.client ? p.server(a.client) : undefined
  if (a.peek && !kept) return undefined
  const client = kept ? a.client! : p.issue(a.name, []).id
  const sv = kept ?? p.server(client)
  if (!sv) throw new Error(t('凭据刚发出就失效了，请重试'))
  return { server: { ...sv, name: p.name }, client }
}

/** 作废一个凭据；插件没跑起来就先记着，它登记时补做 */
export function releaseExternal(source: string, client: string) {
  const p = providers.get(source)
  if (p) p.revoke(client)
  else revokeLater.set(source, (revokeLater.get(source) ?? new Set()).add(client))
}

const cliOf = (id: string) => mcpManagedClis().find((d) => d.id === id)

function manualFor(p: ExternalMcpProvider, id: string): ManualInstall[] {
  const sv = p.server(id)
  if (!sv) return []
  const named = { ...sv, name: p.name }
  return [
    ...mcpManagedClis().map((d) => manualInstall(d, named, cliMcpFile(d))),
    genericInstall(named, t('其他 Agent')),
  ]
}

/** 这个来源在挂载页上是哪一条；插件清单没写 mount（旧版插件）时没有 */
function mountItemOf(p: ExternalMcpProvider) {
  const id = p.source.replace(/^plugin:/, '')
  const group = pluginById(id)?.mount?.tools.find((g) => g.via === 'external')
  return group && toolItemId(id, group.id)
}

/** 挂载时发的接入方：接入方 id → 挂在哪个 CLI 上 */
async function mountedClients(item: string | undefined) {
  const out = new Map<string, string>()
  if (!item) return out
  for (const [cli, m] of Object.entries((await readLedger()).agents))
    if (m.via === 'native' && m.clients[item]) out.set(m.clients[item], cli)
  return out
}

/** 每个 CLI 里这个条目的情况：没装、装的是哪个接入方的、装着别的（用户自己改过或凭据已撤销），挂没挂载 */
async function view(p: ExternalMcpProvider): Promise<ExternalMcpView> {
  const item = mountItemOf(p)
  const mounts = await mountedClients(item)
  const clients = p.clients().map((c) => ({ ...c, ...(mounts.has(c.id) && { mount: mounts.get(c.id) }) }))
  const clis = []
  for (const d of mcpManagedClis()) {
    const cur = (await readCliServers(d).catch(() => ({}) as Record<string, McpServer>))[p.name]
    const owner = cur && clients.find((c) => sameOwn(p, c.id, cur))
    clis.push({
      id: d.id,
      name: d.name,
      file: cliMcpFile(d),
      state: !cur ? ('none' as const) : owner ? ('ours' as const) : ('other' as const),
      ...(owner && { client: owner.id }),
      ...(d.mount && { mountable: true }),
      ...([...mounts.values()].includes(d.id) && { mounted: true }),
    })
  }
  return { name: p.name, ...(item && { item }), clis, clients }
}

function sameOwn(p: ExternalMcpProvider, id: string, cur: McpServer) {
  const sv = p.server(id)
  return !!sv && sameServer({ ...sv, name: p.name }, cur)
}

/**
 * 以前「一键接入」写进这个 CLI 配置里的条目：记着是面板装的、凭据（env）对得上的那一条，手动粘贴的不算。
 * 不比启动命令：里面是当时那个 node 的路径，node 升级后和现在算出来的不一样，那条就永远没人认领、挡着挂载
 */
async function oldEntries(cli: string) {
  const d = cliOf(cli)
  if (!d || !providers.size) return []
  const servers = await readCliServers(d).catch(() => ({}) as Record<string, McpServer>)
  return [...providers.values()].flatMap((p) => {
    const cur = servers[p.name]
    const mine = (id: string) => sameServer({ ...cur, env: p.server(id)?.env ?? {} }, cur)
    const owner = cur && p.clients().find((c) => c.clis.includes(cli) && mine(c.id))
    return owner ? [{ d, p, owner, server: cur }] : []
  })
}

/** 这些名字在它的配置里有，但是面板以前一键写的，挂载时会换掉：查「它自己已经有同名的」时不算 */
export const oldExternalNames = async (cli: string) => (await oldEntries(cli)).map((x) => x.p.name)

/**
 * 挂载接手以前「一键接入」的那几条（names 是这次挂载要带的条目名）：先从它的配置里拿掉——有的 CLI 新条目也写在
 * 同一个文件、用同一个名字，不先拿掉就写不进去。挂载写好以后调 done 作废旧凭据，没写成调 restore 放回原处
 */
export async function takeOldExternal(cli: string, names: string[]) {
  const took = (await oldEntries(cli)).filter((x) => names.includes(x.p.name))
  for (const x of took) await removeCliMcp([cli], x.p.name, (cur) => sameServer(cur, x.server))
  return {
    names: took.map((x) => x.p.name),
    async restore() {
      for (const x of took) await putCliServer(x.d, { ...x.server, name: x.p.name })
    },
    done() {
      for (const { p, owner } of took) {
        const rest = owner.clis.filter((c) => c !== cli)
        // 同一个凭据还装在别的 CLI 里：那边照用，只去掉这一个
        if (rest.length) p.setClis(owner.id, rest)
        else p.revoke(owner.id)
      }
    },
  }
}

export function externalMcpApi() {
  const get = (source: string) => {
    const p = providers.get(source)
    if (!p) throw new Error(t('这个来源没有提供面板外使用（插件没开或版本太旧）'))
    return p
  }
  const guard = (fn: (c: any) => Promise<Response>) => async (c: any) => {
    try {
      return await fn(c)
    } catch (e) {
      return c.json({ error: (e as Error).message }, 400)
    }
  }
  return (
    new Hono()
      .get(
        '/:source',
        guard(async (c) => c.json(await view(get(c.req.param('source'))))),
      )
      // 一键装进一个 CLI：发新凭据写进它的全局配置（同名条目覆盖）。只给挂载不了的 CLI 用
      .post(
        '/:source/install',
        guard(async (c) => {
          const p = get(c.req.param('source'))
          const { cli } = (await c.req.json().catch(() => ({}))) as { cli?: string }
          const d = cli ? cliOf(cli) : undefined
          if (!d) throw new Error(t('面板管不了这个 Agent 的 MCP 配置'))
          // 两个地方都能写的话会出现两套同样的工具
          if (d.mount) throw new Error(t('{cli} 在「挂载到 Agent」里接：勾上这一组工具就行', { cli: d.name }))
          const client = p.issue(t('{cli} · 本机', { cli: d.name }), [d.id])
          const sv = p.server(client.id)
          if (!sv) throw new Error(t('凭据刚发出就失效了，请重试'))
          try {
            await putCliServer(d, { ...sv, name: p.name })
          } catch (e) {
            p.revoke(client.id)
            throw e
          }
          return c.json(await view(p))
        }),
      )
      // 手动安装：发新凭据，返回各 CLI 的命令和配置片段（不写任何文件）
      .post(
        '/:source/manual',
        guard(async (c) => {
          const p = get(c.req.param('source'))
          const { name } = (await c.req.json().catch(() => ({}))) as { name?: string }
          const client = p.issue(String(name ?? '').trim() || t('其他 Agent'), [])
          return c.json({ client, manual: manualFor(p, client.id), view: await view(p) })
        }),
      )
      // 已有接入方的配置再拿一次（换电脑、配置丢了）
      .get(
        '/:source/clients/:id/manual',
        guard(async (c) => {
          const p = get(c.req.param('source'))
          return c.json({ manual: manualFor(p, c.req.param('id')) })
        }),
      )
      .post(
        '/:source/clients/:id/revoke',
        guard(async (c) => {
          const p = get(c.req.param('source'))
          const id = c.req.param('id')
          const mount = (await mountedClients(mountItemOf(p))).get(id)
          // 在这里撤了，挂载目录里的那份条目还在、但再也连不上
          if (mount)
            throw new Error(
              t('这是挂载到 {cli} 时发的：去「挂载到 Agent」取消勾选这一组工具，或者卸下，凭据会跟着作废', {
                cli: cliOf(mount)?.name ?? mount,
              }),
            )
          const sv = p.server(id)
          const rec = p.revoke(id)
          if (!rec) throw new Error(t('没有这个接入方'))
          // 只删带着这个凭据的条目：用户后来手动改成别的的不动
          if (sv)
            await removeCliMcp(
              mcpManagedClis().map((d) => d.id),
              p.name,
              (cur) => sameServer({ ...sv, name: p.name }, cur),
            ).catch(() => {})
          return c.json(await view(p))
        }),
      )
  )
}
