import type { CliDefinition } from '../../shared/clis.ts'
import { isPluginEntry } from '../../shared/mcp-library/plugin-entry.ts'
import { log } from '../log.ts'
import { readCliServers } from '../mcp-store.ts'

/**
 * 面板启动 CLI 时，把全局配置里插件给面板外用的入口（ADR 0098，例如 GPT 生图的 gptimage）这一轮关掉的参数：
 * 面板对话直接挂着同一个插件的工具，CLI 再从全局配置起一份就出现两套，模型走了外面那套就没有进度和图片卡片。
 * 按 CLI 定义的 mcpStore.offArgs 走，没写的返回空。用户自己改过入口（去掉了标记）的不认，照他写的来
 */
export async function pluginEntryOffArgs(def: CliDefinition): Promise<string[]> {
  const store = def.mcpStore
  const off = store?.offArgs
  if (!store || !off?.length) return []
  const servers = await readCliServers({ ...def, mcpStore: store }).catch((e: Error) => {
    // 配置文件读不出来时 CLI 自己也会报，这里不挡启动
    log.warn('mcp', `读不到 ${def.name} 的 MCP 配置，插件的外部入口没关`, { error: e.message })
    return {}
  })
  return (
    Object.entries(servers)
      // 名字要拼进「a.b.c=值」这种参数里：带点或空格的写不进去，插件的入口名也不会这样起
      .filter(([name, sv]) => isPluginEntry(sv) && /^[\w-]+$/.test(name))
      .flatMap(([name]) => off.map((a) => a.replaceAll('{name}', name)))
  )
}
