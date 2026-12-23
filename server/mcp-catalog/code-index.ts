/**
 * 项目接的外部 MCP 服务：每轮建 host 时把没问过的先问一遍，再认出里面的 JetBrains IDE 服务。
 */
import type { Project } from '../../shared/schema.ts'
import { isOwnMcpServer } from '../../shared/tool-names.ts'
import type { IdeMcpServer } from '../../shared/mcp-catalog/code-index.ts'
import { isJetBrainsServer } from '../../shared/mcp-catalog/known-titles.ts'
import { scanProjectMcp } from '../projects/mcp.ts'
import { mcpOverview } from '../mcp-store.ts'
import { askExternalTools, externalToolsOf } from './external-titles.ts'
import { ideProjectOf } from './ide-project.ts'

const WAIT_MS = 4000

const timeout = (ms: number) => new Promise<void>((r) => setTimeout(r, ms).unref?.())

/**
 * 项目目录里的 MCP 配置（.mcp.json 等，CLI 在项目里跑会装上）里没问过的服务，主动问一遍工具表和参数表写进缓存
 * （external-titles.ts）：IDE 服务的参数规矩和第一次 find 都从那份缓存取。最多等 WAIT_MS，超时的后台问完，下一轮就有。
 * 全局配置里的服务不在这里问，免得每个项目都把全局装的所有服务起一遍
 */
export async function askProjectMcp(project: Pick<Project, 'path'> | undefined, cwd: string): Promise<void> {
  if (!project) return
  const dir = cwd || project.path
  const local = (await scanProjectMcp(dir).catch(() => ({ detected: [] }))).detected
  // 同名的后一份算数，和 CLI 在项目目录里跑时用的一致
  const servers = new Map(local.filter((d) => !isOwnMcpServer(d.name)).map((d) => [d.name, d.server]))
  const asks: Promise<void>[] = []
  for (const [name, server] of servers)
    if (!(await externalToolsOf(name))?.fresh) asks.push(askExternalTools(server, dir))
  if (asks.length) await Promise.race([Promise.all(asks), timeout(WAIT_MS)])
}

/**
 * 项目能用的 JetBrains IDE MCP 服务（项目目录里的配置和 CLI 全局配置，按条目名认），它是不是开了「仅路由器」
 * （缓存的工具表里有 execute_tool），以及缓存里各工具的参数表。只读配置和缓存，不主动去问：askProjectMcp 已经在同一轮问过项目里的服务
 */
export async function ideMcpServersFor(
  project: (Pick<Project, 'path'> & { id?: string }) | undefined,
  cwd: string,
): Promise<IdeMcpServer[]> {
  if (!project) return []
  const local = (await scanProjectMcp(cwd || project.path).catch(() => ({ detected: [] }))).detected
  const global = (await mcpOverview().catch(() => ({ servers: [] }))).servers
  const names = new Set([...local.map((d) => d.name), ...global.map((s) => s.name)].filter(isJetBrainsServer))
  const out: IdeMcpServer[] = []
  for (const server of names) {
    const known = await externalToolsOf(server)
    out.push({
      server,
      ...(known?.names.includes('execute_tool') && { router: true }),
      // 参数表：提示词里「谁有 projectPath、谁用 project」照它写（shared/mcp-catalog/code-index.ts 的 ideMcpLines）
      ...(known && Object.keys(known.params).length > 0 && { params: known.params }),
      // IDE 报过「定不了项目」后面板挑出的路径（server/hooks/tool-after-hints.ts 的 ideProjectHint）
      ...(ideProjectOf(project.id, server) && { projectPath: ideProjectOf(project.id, server) }),
    })
  }
  return out
}
