/**
 * 面板的 MCP 库（ADR 0104 三期）：用户在面板里装的 MCP 工具都存在面板自己的数据目录（config/mcp-library.json），
 * 启动 CLI 时带过去，不写进各 CLI 的全局配置（CLI 没有按启动带的办法时才退回写它的配置，见 mcp-store.ts）。
 * 全局的每轮都带，按项目的只给打开了它的项目带。各 CLI 自己配置里已有的条目不在这里，面板只读。
 * 用户勾了「外面也用」的另外挂到面板外的 Agent（ADR 0113，server/mounts/items/my-mcp.ts）。
 * 只有 server/mcp-store.ts（增删改）和 ./run.ts（每轮注入）读写这里
 */
import { z } from 'zod'
import { McpServer } from '../../shared/library.ts'
import { dataPath, readJson, writeJsonAtomic } from '../store.ts'

const FILE = () => dataPath('config/mcp-library.json')

export const LibraryEntry = z.object({
  server: McpServer,
  /** 交给哪些 CLI：能每轮注入的启动时带，不能的退回写进它自己的配置 */
  clis: z.array(z.string()).default([]),
  /** 生效方式。以前这里只存按项目的（全局的在 CLI 配置里），所以老文件里没写的就是按项目 */
  activation: z.enum(['global', 'project']).default('project'),
})
export type LibraryEntry = z.infer<typeof LibraryEntry>

const LibraryFile = z.object({ servers: z.record(z.string(), LibraryEntry).default({}) })

/** 读不懂的条目跳过（不让一条坏数据拖垮整个 MCP 页），文件不在就是空的 */
export async function loadProjectMcp(): Promise<Record<string, LibraryEntry>> {
  const raw = (await readJson(FILE())) as { servers?: Record<string, unknown> } | undefined
  const out: Record<string, LibraryEntry> = {}
  for (const [name, v] of Object.entries(raw?.servers ?? {})) {
    const p = LibraryEntry.safeParse(v)
    if (p.success && p.data.server.name === name) out[name] = p.data
  }
  return out
}

const watchers = new Set<() => void>() // 模块状态：接线，加载时登记的回调

/** 库存了新的以后回调：挂到面板外的那几个服务要跟着换（server/mounts/items/my-mcp.ts） */
export function onProjectMcpSaved(fn: () => void) {
  watchers.add(fn)
  return () => {
    watchers.delete(fn)
  }
}

export async function saveProjectMcp(servers: Record<string, LibraryEntry>) {
  await writeJsonAtomic(FILE(), LibraryFile.parse({ servers }))
  for (const fn of watchers) fn()
}
