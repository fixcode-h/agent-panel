import { Hono } from 'hono'
import type { McpServer } from '../../shared/library.ts'
import { sameServer } from '../../shared/mcp-library/inject.ts'
import { genericInstall, manualInstall, type ManualInstall } from '../../shared/mcp-library/manual.ts'
import type { ExternalMcpView } from '../../shared/mcp-library/external.ts'
import { t } from '../../shared/i18n.ts'
import { cliMcpFile, mcpManagedClis, putCliServer, readCliServers } from '../mcp-store.ts'
import { removeCliMcp } from './cli-entry.ts'

/**
 * 面板外的 Agent 用插件 MCP 的登记处（接口 + 注册表，ADR 0098，用户 2026-12-06「MCP 页提供手动安装」）：
 * 插件（GPT 生图）把「给一个接入方发凭据、撤销凭据」交给这里，设置 →「MCP」的插件页按它统一给出
 * 一键装进各 CLI、手动安装（命令 / 配置片段）、接入方列表和撤销；写哪个 CLI 的哪个文件全按 CLI 定义走。
 * 登记是进程内的：插件 activate 时 register，stop 时调返回的函数撤掉。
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

export function registerExternalMcp(p: ExternalMcpProvider) {
  providers.set(p.source, p)
  return () => {
    if (providers.get(p.source) === p) providers.delete(p.source)
  }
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

/** 每个 CLI 里这个条目的情况：没装、装的是哪个接入方的、装着别的（用户自己改过或凭据已撤销） */
async function view(p: ExternalMcpProvider): Promise<ExternalMcpView> {
  const clients = p.clients()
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
    })
  }
  return { name: p.name, clis, clients }
}

function sameOwn(p: ExternalMcpProvider, id: string, cur: McpServer) {
  const sv = p.server(id)
  return !!sv && sameServer({ ...sv, name: p.name }, cur)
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
      // 一键装进一个 CLI：发新凭据写进它的全局配置（同名条目覆盖）
      .post(
        '/:source/install',
        guard(async (c) => {
          const p = get(c.req.param('source'))
          const { cli } = (await c.req.json().catch(() => ({}))) as { cli?: string }
          const d = cli ? cliOf(cli) : undefined
          if (!d) throw new Error(t('面板管不了这个 Agent 的 MCP 配置'))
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
