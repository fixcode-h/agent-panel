/**
 * 挂载页上「一起用的工具」（ADR 0115）：UEToVS、EmmyLua 这类自己带 MCP 服务的独立程序。有哪些、装没装、接没接由插件说
 * （插件接口 25 的 companions），面板负责显示、替用户往 Agent 的全局配置里写那一条。
 * 它们不是面板的东西：不进挂载账本，卸下挂载时不跟着删；取消时只删和 entry 一样的
 */
import { CLIS, getCli } from '../../shared/clis.ts'
import { t } from '../../shared/i18n.ts'
import type { McpServer } from '../../shared/library.ts'
import { knownCategory, MOUNT_CATEGORIES } from '../../shared/mounts/categories.ts'
import type { Companion, CompanionCtx, CompanionRow, CompanionServer } from '../../shared/mounts/companions.ts'
import { upDirs } from '../capability-router/servers.ts'
import { externalDeps } from '../external/deps.ts'
import { log } from '../log.ts'
import { dropExactEntry, exactEntryMatch, putExactEntry } from '../mcp-library/exact-entry.ts'
import { agentProjectServers, cliMcpFile, mcpManagedClis, readCliServers } from '../mcp-store.ts'
import { resourceChanged } from '../page-events.ts'
import { withPluginLimit } from '../plugins/limit.ts'
import { pluginGate, pluginManifest } from '../plugins/project-gate.ts'
import { runningPlugins } from '../plugins/runtime.ts'
import { scanProjectMcp } from '../projects/mcp.ts'

type Entries = Record<string, CompanionServer>

/** 环境变量、请求头里可能有密钥，不给插件 */
const pick = (sv: McpServer): CompanionServer =>
  sv.transport === 'http' ? { url: sv.url } : { command: sv.command, args: sv.args }
const pickAll = (all: Record<string, McpServer>): Entries =>
  Object.fromEntries(Object.entries(all).map(([name, sv]) => [name, pick(sv)]))

/** 挂载页上的那几列：能挂技能和工具、又有地方写 MCP 服务的 */
const columns = () => {
  const mounts = new Set(CLIS.filter((d) => d.mount).map((d) => d.id))
  return mcpManagedClis().filter((d) => mounts.has(d.id))
}

async function entriesOf(cli: string): Promise<Entries> {
  const def = mcpManagedClis().find((d) => d.id === cli)
  // 读不通当没有：真要写的时候会说是哪个文件、哪里坏了
  return def ? pickAll(await readCliServers(def).catch(() => ({}))) : {}
}

/** 在 root 里开这个 CLI 时，项目配置带来的条目：同名的离 root 近的算数 */
async function projectEntriesOf(cli: string, root: string): Promise<Entries> {
  const def = getCli(cli)
  const files = def?.mcpProbe?.files ?? []
  if (!def || !files.length) return {}
  const out: Entries = {}
  for (const dir of upDirs([root]).reverse())
    for (const x of (await scanProjectMcp(dir)).detected) if (files.includes(x.file)) out[x.name] = pick(x.server)
  // 它自己的全局配置里按项目目录另存的那一份（Claude Code 的 local scope）也只在这个项目里有
  for (const x of await agentProjectServers(root)) if (x.cli === def.name) Object.assign(out, pickAll(x.servers))
  return out
}

/** 给一个插件的上下文；同一次请求里几个插件问同一份配置只读一遍 */
async function contextFor(
  pluginId: string,
  once: <T>(key: string, fn: () => Promise<T>) => Promise<T>,
): Promise<CompanionCtx> {
  const projects: CompanionCtx['projects'] = []
  for (const p of await externalDeps().projects())
    if (p.path?.trim() && (await pluginGate(pluginId, p.id)).on) projects.push({ id: p.id, name: p.name, root: p.path })
  return {
    clis: columns().map((d) => ({ id: d.id, name: d.name, projectFiles: d.mcpProbe?.files ?? [] })),
    entries: (cli) => once(`g:${cli}`, () => entriesOf(cli)),
    projectEntries: (cli, root) => once(`p:${cli}:${root}`, () => projectEntriesOf(cli, root)),
    projects,
  }
}

/** 这个插件的东西在挂载页上最靠前的分类：它的工具和它的技能放在一起 */
function categoryOf(pluginId: string): string {
  const m = pluginManifest(pluginId)?.mount
  const has = new Set([...Object.values(m?.skills ?? {}), ...(m?.tools ?? [])].map((x) => knownCategory(x.category)))
  return MOUNT_CATEGORIES.find((c) => has.has(c.id))?.id ?? ''
}

const slash = (p: string) => p.replaceAll('\\', '/')

async function rowOf(c: Companion, plugin: { id: string; name: string }): Promise<CompanionRow> {
  const match: CompanionRow['match'] = {}
  const files: CompanionRow['files'] = {}
  for (const d of columns()) {
    files[d.id] = slash(cliMcpFile(d))
    const m = c.entry && (await exactEntryMatch(d, c.entry))
    if (m) match[d.id] = m
  }
  return { ...c, from: plugin.name, category: categoryOf(plugin.id), match, files }
}

export async function companionsState(): Promise<{ list: CompanionRow[] }> {
  const seen = new Map<string, Promise<unknown>>()
  const once = <T>(key: string, fn: () => Promise<T>) => {
    if (!seen.has(key)) seen.set(key, fn())
    return seen.get(key) as Promise<T>
  }
  const list: CompanionRow[] = []
  for (const p of runningPlugins()) {
    const ask = p.plugin.companions
    if (!ask) continue
    try {
      const got = await withPluginLimit('probe', async () => ask(await contextFor(p.id, once)))
      for (const c of got) if (!list.some((x) => x.id === c.id)) list.push(await rowOf(c, p))
    } catch (e) {
      // 一个插件出错不挡别的，也不挡挂载页
      log.warn('mounts', '没问到这个插件有哪些一起用的工具', { plugin: p.id, error: (e as Error).message })
    }
  }
  return { list }
}

/** 接上或取消；回整份新的 */
export async function setCompanion(a: { id: string; cli: string; on: boolean; force?: boolean }) {
  const def = columns().find((d) => d.id === a.cli)
  const c = (await companionsState()).list.find((x) => x.id === a.id)
  if (!def || !c) throw new Error(t('没有这个工具，刷新一下页面再试'))
  const { entry } = c
  if (!entry || (entry.clis && !entry.clis.includes(def.id)))
    throw new Error(t('{name} 由它自己接到 {cli}，面板只看不写', { name: c.name, cli: def.name }))
  if (a.on && !c.installed) throw new Error(t('这台电脑还没装 {name}：装好再接', { name: c.name }))
  try {
    if (a.on) await putExactEntry(def, entry)
    else await dropExactEntry(def, entry, { force: a.force })
    log.info('mounts', `${a.on ? '接上' : '取消'}了一起用的工具`, { id: c.id, cli: def.id })
  } finally {
    resourceChanged('mounts')
  }
  return companionsState()
}
