/**
 * 每个 Agent 勾了什么（config/mount-picks.json，格式和联动规则见 shared/mounts/picks.ts）的读写，跟着备份走；
 * 以及算勾选要用的「这个 Agent 的情况」：自带哪些能力、哪些条目在它这里用不了
 */
import type { CliDefinition } from '../../shared/clis.ts'
import { skillOfItem } from '../../shared/mounts/items.ts'
import type { AgentMount } from '../../shared/mounts/ledger.ts'
import { EMPTY_PICKS, MountPicks, type AgentFacts, type AgentPicks } from '../../shared/mounts/picks.ts'
import type { AgentBlocked, MountConflict } from '../../shared/mounts/schema.ts'
import { PANEL_TOOLS } from '../external/entry-server.ts'
import { oldExternalNames } from '../mcp-library/external.ts'
import { dataPath } from '../store.ts'
import { toolConfig } from '../tools/config-file.ts'
import { installConflicts } from './conflicts.ts'
import { serverNameOf, type MountEntry } from './items/index.ts'
import { hooksInline, takenServers } from './pointers/index.ts'

const file = toolConfig<MountPicks>({
  file: dataPath('config/mount-picks.json'),
  schema: MountPicks,
  initial: () => MountPicks.parse({}),
  scope: 'mounts',
})

export const loadPicks = (): Promise<MountPicks> => file.load()
export const picksOf = (all: MountPicks, cli: string): AgentPicks => all.agents[cli] ?? EMPTY_PICKS

/** 换掉一个 Agent 的勾选 */
export const savePicks = (cli: string, next: AgentPicks) =>
  file.update((all) => ({ ...all, agents: { ...all.agents, [cli]: next } }))

/** 把条目挪到别的分类；null 恢复原来的 */
export const saveCategory = (id: string, category: string | null) =>
  file.update((all) => {
    const { [id]: _old, ...rest } = all.categoryOf
    return { ...all, categoryOf: category ? { ...rest, [id]: category } : rest }
  })

export interface AgentSituation extends AgentFacts {
  blocked: Record<string, AgentBlocked>
  /** 以前用「安装到 Agent」装过的同名技能，两种都在 */
  conflicts: MountConflict[]
}

/** m 是它现在的账：面板自己写进去的条目不算「已经有同名的」 */
export async function agentFacts(def: CliDefinition, all: MountEntry[], m?: AgentMount): Promise<AgentSituation> {
  const out: AgentSituation = { caps: def.builtinCaps ?? [], blocked: {}, conflicts: [] }
  if (!def.mount) return out
  const names = new Map(all.flatMap((e) => (serverNameOf(e) ? [[serverNameOf(e)!, e.item.id] as const] : [])))
  // 面板以前「一键接入」写的那条不算：挂载时会把它换掉
  const ours = new Set(await oldExternalNames(def.id))
  // 经面板入口的几组合用一条 panel-tools：用户自己有同名的，写上去就盖掉了他的，这几组全都不挂
  const panel = all.filter((e) => e.viaPanel).map((e) => e.item.id)
  for (const name of await takenServers(def, [...names.keys(), ...(panel.length ? [PANEL_TOOLS] : [])], m)) {
    if (ours.has(name)) continue
    if (names.has(name)) out.blocked[names.get(name)!] = 'taken'
    if (name === PANEL_TOOLS) for (const id of panel) out.blocked[id] = 'taken'
  }
  const guards = all.filter((e) => e.guard)
  if (guards.length && (await hooksInline(def))) for (const e of guards) out.blocked[e.item.id] = 'inline-hooks'
  const skills = new Map(all.flatMap((e) => (e.item.kind === 'skill' ? [[skillOfItem(e.item.id)!, e.item.id]] : [])))
  out.conflicts = await installConflicts(def.id, [...skills.keys()])
  // 改过的那份留着、这一个不挂：两份同名的一起在，两家都会列出两条
  for (const c of out.conflicts) if (c.state === 'changed') out.blocked[skills.get(c.skill)!] = 'installed'
  return out
}
