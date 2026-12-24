/**
 * 能挂到面板外 Agent 的所有条目（接口 + 注册表，ADR 0113）：挂载页、生成挂载目录、写指向都只从这里取。
 * 加一种能力只加一个来源，在 sources 里登记一行
 */
import { MOUNT_CATEGORIES, knownCategory } from '../../../shared/mounts/categories.ts'
import type { MountItem, MountKind } from '../../../shared/mounts/items.ts'
import { loadPicks } from '../picks.ts'
import { bundledSkillSource } from './builtin-skills.ts'
import { guardSource } from './guards.ts'
import { myMcpSource } from './my-mcp.ts'
import { mySkillSource } from './my-skills.ts'
import { panelToolSource } from './panel-tools.ts'
import { pluginToolSource } from './plugin-tools.ts'
import { rulesSource } from './rules.ts'
import type { MountEntry, MountSource } from './source.ts'

export type { MountEntry, MountSource } from './source.ts'

/**
 * 同名时前面的盖过后面的：用户自己的技能排在自带的前面。
 * 写成函数：来源那几个模块会绕回来引用挂载，加载到一半就取值会拿到还没初始化的
 */
const sources = (): MountSource[] => [
  rulesSource,
  mySkillSource,
  bundledSkillSource,
  panelToolSource,
  pluginToolSource,
  myMcpSource,
  guardSource,
]

const KIND_ORDER: MountKind[] = ['rules', 'skill', 'tool', 'mcp', 'hook']
const CATEGORY_ORDER = new Map(MOUNT_CATEGORIES.map((c, i) => [c.id, i])) // 模块状态：常量，加载后不改

/** 要一起勾的工具组不在（插件没登记）或用不了：技能也用不了 */
function withGroupBlocked(item: MountItem, byId: Map<string, MountEntry>): MountItem {
  if (item.blocked || !item.requires.some((id) => !byId.has(id) || byId.get(id)!.item.blocked)) return item
  return { ...item, blocked: 'needs-group' }
}

/** 全部条目，按分类、种类排好；category 已经是用户挪过的 */
export async function mountEntries(): Promise<MountEntry[]> {
  const byId = new Map<string, MountEntry>()
  for (const s of sources()) for (const e of await s.entries()) if (!byId.has(e.item.id)) byId.set(e.item.id, e)
  const { categoryOf } = await loadPicks()
  const all = [...byId.values()].map((e) => {
    const moved = categoryOf[e.item.id]
    const item = withGroupBlocked(e.item, byId)
    return { ...e, item: moved ? { ...item, category: knownCategory(moved) } : item }
  })
  const rank = (e: MountEntry) => (CATEGORY_ORDER.get(e.item.category) ?? 99) * 10 + KIND_ORDER.indexOf(e.item.kind)
  // 同一类、同一种里保持来源给的顺序
  return all.sort((a, b) => rank(a) - rank(b))
}

/** 条目已经不在了的（插件关着）：把它发过的凭据交给原来的来源，等能作废时补做；没有来源认就返回 false */
export const releaseGone = (itemId: string, client: string) => sources().some((s) => s.releaseGone?.(itemId, client))

/** 它自己写进 Agent 配置的 MCP 条目名；不带服务的（技能、约定）和经面板入口的（合用一条 panel-tools）为空 */
export function serverNameOf(e: MountEntry): string | undefined {
  if (!e.server) return undefined
  return e.serverName ?? e.item.id.slice(e.item.id.search(/[^:.]+$/))
}
