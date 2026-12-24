/** 写进两家配置里的那一条 MCP（ADR 0114）：一个 Agent 只有一条，装着所有勾上的面板工具和插件工具 */
import type { CliDefinition } from '../../shared/clis.ts'
import { MOUNT_FILES } from '../../shared/external/files.ts'
import { McpServer } from '../../shared/library.ts'
import { PANEL_ID } from '../../shared/mounts/panel-groups.ts'
import { PLUGIN_ENTRY_ENV } from '../../shared/mcp-library/plugin-entry.ts'
import { mountRoot } from '../mounts/dir/paths.ts'

export const PANEL_TOOLS = 'panel-tools'

/**
 * command 写面板自己的 process.execPath：桌面版的 PATH 里常常没有 node（macOS 从程序坞打开、nvm 装的）。
 * env 必须带 PLUGIN_ENTRY_ENV 标记：面板启动这些 CLI 时只关带标记的，漏了会多出一整套工具
 */
export async function panelToolsServer(def: CliDefinition): Promise<McpServer> {
  return McpServer.parse({
    name: PANEL_TOOLS,
    transport: 'stdio',
    command: process.execPath,
    args: [`${mountRoot()}/${MOUNT_FILES.bridge}`, '--agent', def.id],
    env: { [PLUGIN_ENTRY_ENV]: PANEL_ID },
  })
}
