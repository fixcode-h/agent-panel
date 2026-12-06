import type { McpServer } from '../../shared/library.ts'
import { cliMcpFile, dropCliServer, mcpManagedClis, putCliServer, readCliServers } from '../mcp-store.ts'

/**
 * 把一个 MCP 条目装进 / 移出指定 CLI 的全局配置（ADR 0098）：插件给面板外的 Agent 接入自己的服务时用，
 * 各 CLI 的配置文件位置和格式（JSON / TOML、键名）全按 CLI 定义的 mcpStore 走，插件不自己拼。
 * 和「MCP 工具」页的 saveMcpEntry 不同：只动点名的 CLI，不进面板的 MCP 库、不按项目注入。
 */

export interface CliMcpTarget {
  id: string
  name: string
  /** 全局配置文件 */
  file: string
  /** 这个名字的条目现在在不在 */
  installed: boolean
  /** 在的话是什么（核对是不是插件写的那份） */
  server?: McpServer
}

/** 能写全局 MCP 配置的 CLI，以及名为 name 的条目在不在 */
export async function cliMcpTargets(name: string): Promise<CliMcpTarget[]> {
  const out: CliMcpTarget[] = []
  for (const d of mcpManagedClis()) {
    const sv = (await readCliServers(d).catch(() => ({}) as Record<string, McpServer>))[name]
    out.push({ id: d.id, name: d.name, file: cliMcpFile(d), installed: !!sv, ...(sv && { server: sv }) })
  }
  return out
}

/** 装进这些 CLI（同名的覆盖）；不认识的 CLI id 跳过。返回实际写了的 */
export async function installCliMcp(cliIds: string[], sv: McpServer): Promise<string[]> {
  const done: string[] = []
  for (const d of mcpManagedClis())
    if (cliIds.includes(d.id)) {
      await putCliServer(d, sv)
      done.push(d.id)
    }
  return done
}

/** 从这些 CLI 移除名为 name 的条目；only 给了时只删满足它的（例如认得出是插件写的那份，用户自己另配的同名条目不动） */
export async function removeCliMcp(cliIds: string[], name: string, only?: (sv: McpServer) => boolean) {
  for (const d of mcpManagedClis()) {
    if (!cliIds.includes(d.id)) continue
    const cur = (await readCliServers(d).catch(() => ({}) as Record<string, McpServer>))[name]
    if (!cur || (only && !only(cur))) continue
    await dropCliServer(d, name)
  }
}
