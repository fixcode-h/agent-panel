import type { CliDefinition } from '../../shared/clis.ts'
import type { McpServer } from '../../shared/library.ts'
import { isPluginEntry } from '../../shared/mcp-library/plugin-entry.ts'
import { log } from '../log.ts'
import { readCliServers } from '../mcp-store.ts'
import { loadProjectMcp } from './file.ts'

/** 这个 CLI 自己的配置里现在有哪些 MCP 条目；读不出来时当没有（CLI 自己也会报，这里不挡启动） */
async function ownServers(def: CliDefinition): Promise<Record<string, McpServer>> {
  const store = def.mcpStore
  if (!store) return {}
  return readCliServers({ ...def, mcpStore: store }).catch((e: Error) => {
    log.warn('mcp', `读不到 ${def.name} 的 MCP 配置，里面的条目这一轮没关`, { error: e.message })
    return {}
  })
}

/**
 * 面板启动 CLI 时，把它自己配置里这一轮不该有的条目关掉的参数（按 CLI 定义的 mcpStore.offArgs 走，没写的返回空）：
 * - 插件给面板外用的入口（ADR 0098，例如 GPT 生图的 gptimage）：面板对话直接挂着同一个插件的工具，CLI 再从全局配置起一份
 *   就出现两套，模型走了外面那套就没有进度和图片卡片。用户自己改过入口（去掉了标记）的不认，照他写的来；
 * - 面板库里有、这一轮没带的（没交给这个 CLI、按项目的在这个项目没打开）：外面那份是留着在面板外用的（ADR 0113），
 *   不关的话在面板里关掉开关等于没关。
 * used 是这一轮用到的名字：带上的库条目，和面板、插件自己的服务（同名时关的就是它们了）
 */
export async function pluginEntryOffArgs(def: CliDefinition, used: string[] = []): Promise<string[]> {
  const off = def.mcpStore?.offArgs
  if (!off?.length) return []
  const lib = await loadProjectMcp()
  return (
    Object.entries(await ownServers(def))
      // 名字要拼进「a.b.c=值」这种参数里：带点或空格的写不进去，插件的入口名和库里的条目名也不会这样起
      .filter(([name]) => /^[\w-]+$/.test(name) && !used.includes(name))
      .filter(([name, sv]) => isPluginEntry(sv) || !!lib[name])
      .flatMap(([name]) => off.map((a) => a.replaceAll('{name}', name)))
  )
}

/**
 * 这一轮能带上的库条目：按字段覆盖的 CLI（inject.format = toml，Codex）遇到自己配置里有同名、但一个是本地进程一个是远程地址的，
 * 两份的字段会合在一起，它报「url is not supported for stdio」整个起不来（0.180 实测）。字段没法用参数去掉，
 * 这种就不带，让它用自己配置里那份
 */
export async function injectable(def: CliDefinition, servers: McpServer[]): Promise<McpServer[]> {
  if (def.mcpStore?.inject?.format !== 'toml' || !servers.length) return servers
  const own = await ownServers(def)
  return servers.filter((sv) => {
    const clash = !!own[sv.name] && own[sv.name].transport !== sv.transport
    if (clash)
      log.warn('mcp', `${def.name} 自己的配置里也有「${sv.name}」，连接方式和面板里的不一样，这一轮用它自己那份`)
    return !clash
  })
}
