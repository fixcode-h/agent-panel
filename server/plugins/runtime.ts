import { mkdir } from 'node:fs/promises'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { t } from '../../shared/i18n.ts'
import type { PluginConfig } from '../../shared/plugins/types.ts'
import type { ActivateServer, PluginAction, PluginRun, PluginRunTools, ServerPlugin } from './sdk.ts'
import { log } from '../log.ts'
import { withPluginLimit } from './limit.ts'
import { closePluginMcp, openPluginMcp, type PluginRunHooks, type RunConfirm } from './mcp.ts'
import type { DeferredPluginServer } from './more-tools.ts'
import { deferredIn, deferredServerNote } from '../../shared/plugins/deferred-tools.ts'
import { pluginDataDir, type Installed } from './store.ts'
import { pluginPages } from './pages.ts'
import { noteMountError } from '../mcp-catalog/last-run.ts'
import { pluginGate, pluginProjectsApi } from './project-gate.ts'
import { pluginFilesApi } from '../file-index/plugin-files.ts'
import { getSecret, setSecret } from '../secrets/store.ts'
import { credentialStore } from '../secrets/integration-credentials.ts'
import { pluginTasksApi } from './plugin-tasks.ts'

/**
 * 插件的服务端部分在面板进程里跑（ADR 0059）：插件打开时 import 包里的 server 入口、调 activate，
 * 关掉、删除、升级、参数要求重启时调 stop。入口报错只影响这个插件：错误记下来显示在插件页上，面板照常。
 */
interface Active {
  key: string
  /** 插件的显示名：对话里的警告行要写明是哪个插件 */
  name: string
  plugin: ServerPlugin
  cfg: PluginConfig
  /** 撤掉插件登记的页面回调（推送通道） */
  dispose: () => void
}
const active = new Map<string, Active>() // 模块状态：会话，跟着进程或连接一起没
const errors = new Map<string, string>()

/** 同一个包重装、升级后要重新 import：按安装时间区分模块地址，ESM 缓存里的旧版本不会被拿来用 */
const keyOf = (p: Installed) => `${p.dir}|${p.installedAt}|${p.manifest.version}`

export const pluginError = (id: string) => errors.get(id) ?? ''

async function start(p: Installed, config: () => PluginConfig) {
  const id = p.manifest.id
  if (!p.manifest.server) return
  const entry = path.join(p.dir, p.manifest.server)
  const dataDir = pluginDataDir(id)
  await mkdir(dataDir, { recursive: true })
  // 开放给插件的面板模块（插件接口 4）：插件入口里的 import 在模块加载时就要取到，所以先挂上
  ;(await import('./host-modules.ts')).exposeHostModules()
  const mod = (await import(
    `${pathToFileURL(entry).href}?v=${encodeURIComponent(p.installedAt || p.manifest.version)}`
  )) as {
    default?: ActivateServer
  }
  if (typeof mod.default !== 'function') throw new Error(`${p.manifest.server} 没有默认导出 activate`)
  const activate = mod.default
  const pages = pluginPages(id)
  const plugin = await withPluginLimit('activate', () =>
    activate({
      id,
      version: p.manifest.version,
      previousVersion: p.previousVersion,
      dir: p.dir,
      dataDir,
      config,
      log: {
        info: (msg, data) => log.info(`plugin:${id}`, msg, data),
        warn: (msg, data) => log.warn(`plugin:${id}`, msg, data),
      },
      t,
      pages: pages.api,
      projects: pluginProjectsApi(id),
      files: pluginFilesApi(id),
      secrets: {
        get: (k) => getSecret(`plugin:${id}`, k),
        set: (k, v) => setSecret(`plugin:${id}`, k, v),
      },
      integrations: {
        // 用到时再加载：integrations.ts 连带加载设置和界面语言，静态引入会让只测插件运行时的单测换了语言
        get: async (iid, refresh) => (await import('../integrations.ts')).integrationState(iid, refresh),
        credentials: credentialStore,
      },
      tasks: pluginTasksApi(id),
    }),
  ).catch((e) => {
    pages.dispose()
    throw e
  })
  active.set(id, { key: keyOf(p), name: p.manifest.name, plugin, cfg: config(), dispose: pages.dispose })
  log.info('plugin', `已启动插件 ${p.manifest.name}`, { id, version: p.manifest.version })
}

export async function stopPlugin(id: string) {
  const a = active.get(id)
  active.delete(id)
  closePluginMcp(id)
  if (!a) return
  a.dispose()
  try {
    if (a.plugin.stop) await withPluginLimit('stop', () => a.plugin.stop!())
  } catch (e) {
    log.warn('plugin', `插件停止时出错：${id}`, { error: (e as Error).message })
  }
}

/** 让运行中的插件和「装着且开着」的列表一致：多的停掉，少的启动，包换了的重启 */
export async function syncRuntime(
  list: Installed[],
  on: (id: string) => boolean,
  config: (id: string) => PluginConfig,
) {
  const want = new Map(list.filter((p) => on(p.manifest.id)).map((p) => [p.manifest.id, p]))
  for (const id of [...active.keys()]) {
    const p = want.get(id)
    if (!p || keyOf(p) !== active.get(id)!.key) await stopPlugin(id)
  }
  for (const id of [...errors.keys()]) if (!want.has(id)) errors.delete(id)
  for (const [id, p] of want) {
    if (active.has(id) || !p.manifest.server) continue
    try {
      errors.delete(id)
      await start(p, () => config(id))
    } catch (e) {
      errors.set(id, (e as Error).message)
      log.warn('plugin', `插件启动失败：${id}`, { error: (e as Error).message })
    }
  }
}

/** 参数改了：插件说要重启就 stop 再 start */
export async function pluginConfigChanged(p: Installed, next: PluginConfig, config: () => PluginConfig) {
  const a = active.get(p.manifest.id)
  if (!a) return
  const prev = a.cfg
  a.cfg = next
  let restart = false
  try {
    if (a.plugin.onConfig) restart = !!(await withPluginLimit('onConfig', () => a.plugin.onConfig!(next, prev)))
  } catch (e) {
    log.warn('plugin', `插件处理参数变化出错：${p.manifest.id}`, { error: (e as Error).message })
  }
  if (!restart) return
  await stopPlugin(p.manifest.id)
  try {
    await start(p, config)
  } catch (e) {
    errors.set(p.manifest.id, (e as Error).message)
  }
}

export const runningPlugin = (id: string) => active.get(id)?.plugin

/** 开着的插件里认领了这个扩展名（小写、不带点）的文本化接口；按插件启动先后取第一个 */
export function textifierFor(ext: string) {
  for (const [id, a] of active) {
    const tx = a.plugin.textify
    if (tx?.exts.some((e) => e.toLowerCase() === ext)) return { id, ...tx }
  }
  return undefined
}

/** 在跑的插件（设置 →「MCP」列能力目录、自检用）：id、显示名和服务端入口 */
export const runningPlugins = () => [...active].map(([id, a]) => ({ id, name: a.name, plugin: a.plugin }))

/** 开着的插件登记的面板动作（插件接口 6）：动作表每次现取，插件关掉就没了 */
export function pluginActions(): PluginAction[] {
  return [...active.values()].flatMap((a) => a.plugin.actions ?? [])
}

/** 一个插件登记的动作名和显示名：网页按它把 app_do 那一行标成插件自己的名字，不和「操作软件」混在一起 */
export const pluginActionsOf = (id: string) =>
  (active.get(id)?.plugin.actions ?? []).map((a) => ({ name: a.name, title: a.title }))

/** 插件页上的运行状态 */
export async function pluginStatus(id: string) {
  const p = active.get(id)?.plugin
  if (!p?.status) return undefined
  try {
    return await withPluginLimit('status', () => p.status!())
  } catch (e) {
    return { error: (e as Error).message }
  }
}

/** 一个插件这一轮没挂上工具：对话里要写一行警告（硬规则：错误显示给用户，不只写日志） */
export interface PluginToolError {
  id: string
  name: string
  error: string
}

/** 这一轮有几个工具收进 more_tools。没有父对话模式的对话（子对话、子任务、节点）不收，不用去问 */
const hiddenTools = async (run: PluginRun, s: PluginRunTools['servers'][number]) =>
  run.parentMode
    ? (await withPluginLimit('tools', () => s.tools())).filter((x) => deferredIn(x, run.parentMode)).length
    : 0

/**
 * 一轮对话开始：问每个开着的插件要不要挂工具，要的开 MCP 会话（令牌只在这一轮有效）。
 * 插件出错、超时不拦对话：这一轮不挂它的工具，错误交回 runner 在对话里写警告行。
 * 各插件同时问（限时见 limit.ts），一个插件慢不叠加到别的插件上
 */
export async function pluginToolsForRun(run: PluginRun, confirm?: RunConfirm, hooks?: PluginRunHooks) {
  /** more：这个服务有收起来的工具时，面板服务的 more_tools 经它列、查、调 */
  const servers: { name: string; url: string; more?: DeferredPluginServer }[] = []
  const hints: string[] = []
  const turnNotes: string[] = []
  const closers: (() => void)[] = []
  // 归插件的对话（插件接口 23）：这一轮结束时回调插件收口
  const enders: { id: string; fn: NonNullable<PluginRunTools['onEnd']> }[] = []
  const errors: PluginToolError[] = []
  const notices: { name: string; text: string }[] = []
  // 按项目生效的插件（插件接口 9）：这个项目没打开的不问，连 tools(run) 都不调。
  // 归插件自己的对话（task.plugin 以「<插件 id>.」开头，插件接口 23）不属于项目，它自己的插件照样问
  const own = (id: string) => !!run.pluginTask?.startsWith(`${id}.`)
  const gates = await Promise.all([...active].map(async ([id]) => own(id) || (await pluginGate(id, run.projectId)).on))
  const asked = [...active].filter(([, a], i) => a.plugin.tools && gates[i])
  const answers = await Promise.allSettled(asked.map(([, a]) => withPluginLimit('tools', () => a.plugin.tools!(run))))
  for (const [i, [id, a]] of asked.entries()) {
    const ans = answers[i]!
    if (ans.status === 'rejected') {
      const error = (ans.reason as Error)?.message ?? String(ans.reason)
      errors.push({ id, name: a.name, error })
      log.warn('plugin', `插件给对话挂工具时出错：${id}`, { error })
      noteMountError(run.taskId, `${a.name}：${error}`)
      continue
    }
    try {
      const r = ans.value
      if (!r || 'skip' in r) continue
      for (const s of r.servers) {
        // 服务的作用和用法说明在握手时作为 MCP 的 instructions 交给 CLI（插件接口 8）；读不读由 CLI 决定，hint 照旧接在消息后面。
        // 有工具收进 more_tools 的补一句在哪：清单和这里每次起 CLI 都是新的，旧会话接着用时两边一起变
        const hidden = await hiddenTools(run, s)
        const instructions = [s.summary, r.hint, hidden && deferredServerNote(s.name, hidden)]
          .filter(Boolean)
          .join('\n\n')
        const m = openPluginMcp(id, s.name, run.taskId, s.tools, confirm, hooks, instructions, run.parentMode)
        servers.push({ name: m.name, url: m.url, ...(hidden && { more: m.more }) })
        closers.push(m.close)
      }
      if (r.hint) hints.push(r.hint)
      if (r.turnNote) turnNotes.push(r.turnNote)
      if (r.onEnd) enders.push({ id, fn: r.onEnd })
      for (const text of r.notices ?? []) if (String(text).trim()) notices.push({ name: a.name, text: String(text) })
    } catch (e) {
      errors.push({ id, name: a.name, error: (e as Error).message })
      log.warn('plugin', `插件给对话挂工具时出错：${id}`, { error: (e as Error).message })
    }
  }
  return {
    servers,
    hint: hints.join('\n\n'),
    turnNote: turnNotes.join('\n\n'),
    errors,
    notices,
    close: (aborted = false) => {
      closers.forEach((c) => c())
      for (const e of enders)
        void Promise.resolve()
          .then(() => e.fn({ aborted }))
          .catch((err) => log.warn('plugin', `插件收口这一轮时出错：${e.id}`, { error: (err as Error).message }))
    },
  }
}
