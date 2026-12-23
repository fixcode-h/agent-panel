import { customToolsContract } from '@shared/api-contract/custom-tools'
import { usable, type ToolEntry } from '@shared/custom-tools/schema'
import { call } from '@/lib/api/call'

/**
 * 「/」菜单里的自建工具（ADR 0082）：同一个项目一分钟内用缓存，和 CLI 命令一样只在开始输入「/」时读。
 * 在页面上存、删、停用后马上作废（use-custom-tools.ts 调），不然刚停用的工具还能从「/」里选到
 */
const cache = new Map<string, { at: number; list: Promise<ToolEntry[]> }>() // 模块状态：按项目缓存的读取结果，过期、失败或改过时删掉重读

export function loadUsableTools(projectId: string) {
  const hit = cache.get(projectId)
  if (hit && Date.now() - hit.at < 60_000) return hit.list
  const list = call(customToolsContract.list, { query: projectId ? { projectId } : {} }).then((r) => usable(r.entries))
  cache.set(projectId, { at: Date.now(), list })
  list.catch(() => cache.delete(projectId))
  return list
}

export const dropUsableTools = () => cache.clear()
