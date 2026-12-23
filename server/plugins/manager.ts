import path from 'node:path'
import type { Agent, Project, ProjectCategory, Settings, Workflow } from '../../shared/schema.ts'
import type { BuiltinOps, BuiltinState } from '../../shared/builtin/install.ts'
import type { ProjectCapabilities } from '../../shared/projects/capabilities.ts'
import {
  addPluginContent,
  MOVED_TO_PLUGINS,
  planPluginRemoval,
  pluginKeys,
  type ContentKeys,
  type PluginRemoval,
} from '../../shared/builtin/plugin-content.ts'
import {
  pluginConfig,
  pluginEnabled,
  pluginOn,
  setEnabledPlugins,
  setInstalledPlugins,
} from '../../shared/plugins/index.ts'
import { splitByRequires } from '../../shared/plugins/requires.ts'
import type { PluginManifest } from '../../shared/plugins/types.ts'
import { BUILTIN_AGENTS } from '../../shared/builtin/agents.ts'
import { BUILTIN_WORKFLOWS } from '../../shared/builtin/workflows.ts'
import { removePluginSkills, setPluginSkillSources } from '../bundled-skills.ts'
import { syncSkillsEverywhere } from '../skills/sync.ts'
import { clearSlashCache } from '../slash.ts'
import { log } from '../log.ts'
import { getSettings, updateSettings } from '../settings.ts'
import { DATA_DIR, writeJsonAtomic } from '../store.ts'
import { pluginConfigChanged, stopPlugin, syncRuntime } from './runtime.ts'
import { configureProjectGate } from './project-gate.ts'
import { syncDeclared } from './declared-sync.ts'
import { brokenByRequires, type BrokenEntry } from './broken.ts'
import { listInstalled, packageDir, removePackage, rollbackPackage, type Installed } from './store.ts'
import { dropSecrets } from '../secrets/store.ts'

/**
 * 插件的装、删、开、关（ADR 0059）。核心数据（角色、工作流、项目）的读写由 server/index.ts 在启动时交进来，
 * 这里只按插件清单算该加什么、该删什么：
 * - 打开：插件的角色和工作流按「添加内置工作流」建出来，服务端入口启动；
 * - 关掉、删除：服务端停掉，没改过、没人用的角色和工作流副本删掉（先备份）、没改过的技能删掉，改过的和在用的留下并说明；
 * - 删除再多一步：删掉插件目录、插件自己的数据和设置里的参数。
 */
export interface PluginDeps {
  state: () => Promise<BuiltinState>
  projects: () => Promise<Project[]>
  categories: () => Promise<ProjectCategory[]>
  ops: BuiltinOps
  deleteAgent: (id: string) => Promise<unknown>
  deleteWorkflow: (id: string) => Promise<unknown>
  /** 改项目打开了的能力（插件接口 9 的 PluginServerContext.projects.enable 用） */
  setCapabilities: (projectId: string, caps: ProjectCapabilities) => Promise<void>
  /** 项目的文档根（插件接口 15 的 PluginServerContext.projects.docRoot 用） */
  docRoot: (project: Project) => Promise<string>
}

let deps: PluginDeps | undefined // 模块状态：接线，启动时登记
let installed: Installed[] = [] // 模块状态：会话，跟着进程或连接一起没
let broken: BrokenEntry[] = [] // 模块状态：会话，跟着进程或连接一起没

export const installedList = () => installed
export const brokenList = () => broken
export const findInstalled = (id: string) => installed.find((p) => p.manifest.id === id)
export const findBroken = (id: string) => broken.find((p) => p.id === id)

/** 重读装着的插件，同步到共享层的列表、技能来源和运行中的服务端部分 */
export async function reloadPlugins() {
  const r = await listInstalled()
  // 依赖插件没装、版本太旧的不加载（插件接口 10），和读不出来的一起列在「出错」里，写明缺什么
  const split = splitByRequires(
    r.ok.map((p) => ({ id: p.manifest.id, version: p.manifest.version, requires: p.manifest.requires, p })),
    r.broken.map((b) => b.id),
  )
  installed = split.ok.map((x) => x.p)
  const lacking = r.ok.filter((p) => split.bad.has(p.manifest.id))
  broken = [
    ...r.broken,
    // 安装记录丢了的包，来源兜底成插件目录自己（store.ts）：那不是链接的本机目录，卡片上不能给「重新链接」
    ...lacking.map((p) =>
      brokenByRequires(
        p.manifest,
        split.bad.get(p.manifest.id)!,
        p.source.ref === packageDir(p.manifest.id) ? undefined : p.source,
      ),
    ),
  ]
  setInstalledPlugins(installed.map((p) => p.manifest))
  setPluginSkillSources(installed.map((p) => ({ id: p.manifest.id, dir: p.dir, stamp: p.installedAt })))
  const s = await getSettings()
  setEnabledPlugins(s.plugins)
  // 插件带的技能跟着装删换：数据目录里换成最新、装到 Agent 的跟上（ADR 0100），后台跑
  void syncSkillsEverywhere()
  // 插件带的「/」命令跟着装删换：菜单别用缓存里的旧列表
  clearSlashCache()
  await syncRuntime(
    installed,
    (id) => pluginOn(s.plugins, id),
    (id) => pluginConfig(getCachedPlugins(), id),
  )
  await syncDeclared(
    installed,
    (id) => pluginOn(s.plugins, id),
    (id) => pluginConfig(s.plugins, id),
  )
}

/** 插件读参数时取最新的设置（保存设置后不用重启插件就能读到） */
let cachedPlugins: Settings['plugins'] | undefined // 模块状态：配置副本，重启时重读
const getCachedPlugins = () => cachedPlugins

async function backupRemoved(workflows: Workflow[], agents: Agent[], reason: string) {
  if (!workflows.length && !agents.length) return ''
  const stamp = new Date().toISOString().replace(/[:.]/g, '-')
  const file = path.join(DATA_DIR, 'backup', `removed-plugin-content-${stamp}.json`)
  await writeJsonAtomic(file, { reason, removedAt: new Date().toISOString(), workflows, agents })
  return file
}

/** 按 key 清副本：没改过、没人用的删（先备份），其余的留下并返回原因 */
async function removeContent(keys: ContentKeys, reason: string): Promise<PluginRemoval> {
  if (!deps) return { workflows: [], agents: [], kept: [] }
  const plan = planPluginRemoval(keys, await deps.state(), await deps.projects(), await deps.categories())
  if (plan.workflows.length || plan.agents.length) {
    const file = await backupRemoved(plan.workflows, plan.agents, reason)
    for (const w of plan.workflows) await deps.deleteWorkflow(w.id)
    for (const a of plan.agents) await deps.deleteAgent(a.id)
    log.info('plugin', reason, {
      workflows: plan.workflows.map((w) => w.name),
      agents: plan.agents.map((a) => a.name),
      backup: file,
    })
  }
  return plan
}

/** 插件关掉后要清的：角色、工作流副本和技能 */
async function turnOff(p: Pick<Installed, 'manifest'>, why: string) {
  await stopPlugin(p.manifest.id)
  const content = await removeContent(ownKeys(p.manifest), why)
  const skills = await removePluginSkills(p.manifest.id)
  // 技能来源变了：对一遍账、清旧副本（装到 Agent 的副本归用户，不跟着卸）
  void syncSkillsEverywhere()
  return { kept: content.kept, skillsKept: skills.kept }
}

/**
 * 插件带的角色、工作流的 key，去掉和面板内置重名的：重名的插件加载不了（parseManifest 拒绝），
 * 删它的时候按 builtin:<key> 去清，会把面板自己的内置角色删掉
 */
function ownKeys(m: PluginManifest): ContentKeys {
  const keys = pluginKeys(m)
  return {
    agents: keys.agents.filter((k) => !BUILTIN_AGENTS.some((a) => a.key === k)),
    workflows: keys.workflows.filter((k) => !BUILTIN_WORKFLOWS.some((w) => w.key === k)),
  }
}

async function turnOn(p: Installed) {
  if (!deps) return
  const r = await addPluginContent(p.manifest, await deps.state(), deps.ops)
  if (r.workflows.length || r.agents.length)
    log.info('plugin', `插件 ${p.manifest.name} 的内容已添加`, {
      workflows: r.workflows.map((w) => w.name),
      agents: r.agents.map((a) => a.name),
    })
}

/**
 * 启动时：先读装着的插件；关着的插件、以前内置现在挪进插件（插件没装或关着）的模板，本机没改过没人用的副本清掉。
 * 在内置模板安装（ensureProjectWorkflows）之前调用：开着的插件带的角色和工作流要算进内置列表
 */
export async function initPlugins(d: PluginDeps) {
  deps = d
  configureProjectGate({
    projects: d.projects,
    manifest: (id) => findInstalled(id)?.manifest,
    setCapabilities: d.setCapabilities,
    docRoot: d.docRoot,
  })
  cachedPlugins = (await getSettings()).plugins
  await reloadPlugins()
}

/** 内置模板装完之后：清理关着的插件留下的副本 */
export async function cleanupDisabledPlugins() {
  for (const p of installed)
    if (!pluginEnabled(p.manifest.id))
      await removeContent(pluginKeys(p.manifest), `插件 ${p.manifest.name} 关着，已清掉它的内容`)
  for (const [id, keys] of Object.entries(MOVED_TO_PLUGINS))
    if (!pluginEnabled(id))
      await removeContent(keys, '以前内置、现在挪进插件的模板：插件没装或关着，已清掉没改过的副本')
}

/** 设置里插件的开关、参数变了（保存设置之后调用） */
export async function applyPluginSettings(prev: Settings['plugins'], next: Settings['plugins']) {
  cachedPlugins = next
  clearSlashCache()
  const result: Record<string, { kept: PluginRemoval['kept']; skillsKept: string[] }> = {}
  for (const p of installed) {
    const id = p.manifest.id
    const was = pluginOn(prev, id)
    const now = pluginOn(next, id)
    if (!was && now) await turnOn(p)
    else if (was && !now) result[id] = await turnOff(p, `插件 ${p.manifest.name} 已关掉，清掉它的内容`)
    else if (now && JSON.stringify(pluginConfig(prev, id)) !== JSON.stringify(pluginConfig(next, id)))
      await pluginConfigChanged(p, pluginConfig(next, id), () => pluginConfig(getCachedPlugins(), id))
  }
  await syncRuntime(
    installed,
    (id) => pluginOn(next, id),
    (id) => pluginConfig(getCachedPlugins(), id),
  )
  // 插件接口 11：MCP 退回全局写入、托管进程跟着开关走
  await syncDeclared(
    installed,
    (id) => pluginOn(next, id),
    (id) => pluginConfig(next, id),
  )
  return result
}

/** 改一个插件的开关或参数：写进设置，再按变化处理 */
export async function updatePlugin(
  id: string,
  patch: { enabled?: boolean; config?: Record<string, string | number | boolean> },
) {
  const { prev, saved } = await updateSettings((s) => {
    const cur = s.plugins[id] ?? { enabled: false, config: {} }
    const next = {
      enabled: patch.enabled ?? cur.enabled,
      config: patch.config ? { ...cur.config, ...patch.config } : cur.config,
    }
    return { ...s, plugins: { ...s.plugins, [id]: next } }
  })
  return applyPluginSettings(prev.plugins, saved.plugins)
}

/** 删除插件：开着的先按关掉处理（没加载起来的只要清单还读得出，也照样清它带进来的副本），再删目录、插件数据和设置里的记录 */
export async function uninstallPlugin(id: string) {
  const p = withManifest(id)
  let out: { kept: PluginRemoval['kept']; skillsKept: string[] } = { kept: [], skillsKept: [] }
  if (p) out = await turnOff(p, `插件 ${p.manifest.name} 已删除，清掉它的内容`)
  else await stopPlugin(id)
  await removePackage(id)
  await dropSecrets(`plugin:${id}`)
  if ((await getSettings()).plugins[id]) {
    const { saved } = await updateSettings((s) => {
      const { [id]: _gone, ...plugins } = s.plugins
      return { ...s, plugins }
    })
    cachedPlugins = saved.plugins
  }
  await reloadPlugins()
  log.info('plugin', `已删除插件 ${p?.manifest.name ?? id}`)
  return out
}

/**
 * 装完、升级完：重读；开着的插件补上新版本多出来的角色和工作流。
 * 第一次装（设置里还没有它）直接打开，不用再去插件页手动开（用户 2026-11-15 定）；
 * 以前装过、被关掉的，升级后照旧关着
 */
export async function afterInstall(id: string) {
  await reloadPlugins()
  const p = findInstalled(id)
  if (p && !(await getSettings()).plugins[id]) {
    await updatePlugin(id, { enabled: true })
    return
  }
  if (p && pluginEnabled(id)) await turnOn(p)
}

/** 退回上一版（插件框架改进 B4）：先停掉现在这版，换回上一版再按装完处理（开着的照常启动、补内容） */
export async function rollbackPlugin(id: string) {
  await stopPlugin(id)
  await rollbackPackage(id)
  await afterInstall(id)
  log.info('plugin', `插件 ${id} 已退回上一版`, { version: findInstalled(id)?.manifest.version })
}

/** 装着的插件的清单；没加载起来的、清单还读得出来的也算 */
function withManifest(id: string): Pick<Installed, 'manifest'> | undefined {
  const manifest = findBroken(id)?.manifest
  return findInstalled(id) ?? (manifest && { manifest })
}

/** 插件页上「关着时会留下什么」：关着的插件按现在的数据算一遍要保留的副本（只算不删） */
export async function keptPreview(id: string) {
  const p = withManifest(id)
  if (!p || !deps) return []
  return planPluginRemoval(ownKeys(p.manifest), await deps.state(), await deps.projects(), await deps.categories())
}
