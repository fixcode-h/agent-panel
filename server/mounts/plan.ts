/**
 * 一个 Agent 现在该挂成什么样（ADR 0113）：按勾选算出挂哪些技能和服务、约定怎么写、挂载目录里放什么。
 * 这里只算，不写盘、不发凭据；写在 ./apply.ts，页面状态在 ./state.ts，两边用同一份结果
 */
import { frontField } from '../../shared/library.ts'
import type { CliDefinition } from '../../shared/clis.ts'
import type { AgentMount } from '../../shared/mounts/ledger.ts'
import { RULES_ID, skillOfItem } from '../../shared/mounts/items.ts'
import { checkedIds, type AgentPicks } from '../../shared/mounts/picks.ts'
import type { IndexedSkill } from '../../shared/mounts/skill-index.ts'
import { pluginSkillGuide } from '../../shared/plugins/index.ts'
import { builtinGuide } from '../../shared/skills/catalog.ts'
import { skillCatalog } from '../shared-doc/index.ts'
import { agentDoc, docBlock } from './dir/doc.ts'
import { agentDocPath, agentMountDir } from './dir/paths.ts'
import type { MountEntry } from './items/index.ts'
import { agentFacts, type AgentSituation } from './picks.ts'

export interface AgentPlan {
  def: CliDefinition
  /** 挂载目录里它的那一份（/ 分隔） */
  dir: string
  /** 能用新挂法；不能的只写一段文字指路 */
  native: boolean
  facts: AgentSituation
  checked: Set<string>
  /** 勾着的条目 */
  entries: MountEntry[]
  /** 勾了要经面板对外入口的：多写一条 panel-tools */
  viaPanel: boolean
  /** 勾着的自动保护 */
  guards: string[]
  /** 技能名 → 整棵树 */
  skills: Map<string, Map<string, Buffer>>
  /** 它的 AGENTS.md */
  doc: string
  /** 写进全局说明的那一段；没勾「通用约定」时没有 */
  block?: string
}

/**
 * 面板刚启动、插件更新时，插件的入口还没登记上，那一组工具这一刻显示「没跑起来」。已经挂着的先当成照旧：
 * 马上撤掉再写回来，两家的配置每次启动都要改两遍，开着的会话也会丢工具。要它的技能跟着照旧
 */
export function holdMounted(entries: MountEntry[], m: AgentMount | undefined): MountEntry[] {
  const held = new Set(
    entries.filter((e) => e.item.blocked === 'plugin-old' && m?.clients[e.item.id]).map((e) => e.item.id),
  )
  if (!held.size) return entries
  const gone = new Set(entries.filter((e) => e.item.blocked && !held.has(e.item.id)).map((e) => e.item.id))
  const known = new Set(entries.map((e) => e.item.id))
  return entries.map((e) => {
    const free =
      held.has(e.item.id) ||
      (e.item.blocked === 'needs-group' && e.item.requires.every((id) => known.has(id) && !gone.has(id)))
    return free ? { ...e, item: { ...e.item, blocked: undefined } } : e
  })
}

/** 短索引里的一句「什么时候用」：自带的、插件的用登记的说明，用户自己的用 SKILL.md 的 description */
function whenOf(e: MountEntry, files: Map<string, Buffer>): string {
  const guide = e.item.source === 'mine' ? undefined : (builtinGuide(e.item.name) ?? pluginSkillGuide(e.item.name))
  return guide ?? frontField(files.get('SKILL.md')?.toString('utf8') ?? '', 'description')
}

export async function planAgent(
  def: CliDefinition,
  a: { all: MountEntry[]; picks: AgentPicks; mount?: AgentMount },
): Promise<AgentPlan> {
  const facts = await agentFacts(def, a.all, a.mount)
  const dir = agentMountDir(def.id)
  const doc = agentDocPath(def.id)
  if (!def.mount) {
    // 只能写一段文字指路的：约定里带一份技能目录，以前关掉的照旧不列
    const off = new Set(a.picks.off.flatMap((id) => skillOfItem(id) ?? []))
    const catalog = (await skillCatalog(off)).filter((s) => s.listed)
    return {
      def,
      dir,
      native: false,
      facts,
      checked: new Set(),
      entries: [],
      viaPanel: false,
      guards: [],
      skills: new Map(),
      doc: await agentDoc({ cli: def.id, rules: true, catalog }),
      block: docBlock(def, doc),
    }
  }
  const items = a.all.map((e) => e.item)
  const checked = checkedIds(items, a.picks, facts)
  const entries = a.all.filter((e) => checked.has(e.item.id))
  const skills = new Map<string, Map<string, Buffer>>()
  const index: IndexedSkill[] = []
  for (const e of entries) {
    if (!e.files) continue
    const files = await e.files()
    skills.set(e.item.name, files)
    index.push({ name: e.item.name, when: whenOf(e, files) })
  }
  const rules = checked.has(RULES_ID)
  return {
    def,
    dir,
    native: true,
    facts,
    checked,
    entries,
    viaPanel: entries.some((e) => e.viaPanel),
    guards: entries.flatMap((e) => e.guard ?? []),
    skills,
    doc: await agentDoc({ cli: def.id, rules }),
    ...(rules && { block: docBlock(def, doc, index) }),
  }
}
