/**
 * 开着的插件给对话挂的工具里、写了 external 的那些（ADR 0114）。归哪一组看清单的 mount.tools：
 * 没归进任何一组的用户勾不了，也就不列
 */
import { homedir } from 'node:os'
import { byName, nearRoot, type NearRoot } from '../../../shared/external/near.ts'
import { toolItemId } from '../../../shared/mounts/items.ts'
import { activePlugins, type PluginManifest } from '../../../shared/plugins/index.ts'
import { externalToolNames, pluginToolsOutside } from '../../plugins/runtime.ts'
import type { PluginRun } from '../../plugins/sdk.ts'
import { extTool, outsideName } from './ext-tool.ts'
import { whichProject } from './no-project.ts'
import type { ExtSource, ExtSourceAsk } from './source.ts'

const WIN = process.platform === 'win32'

/** 对外的工具名 → 挂载页的条目 id */
export function groupsOf(m: PluginManifest): Map<string, string> {
  const groups = (m.mount?.tools ?? []).filter((g) => g.via === 'entry')
  return new Map(groups.flatMap((g) => g.tools.map((name) => [outsideName(name), toolItemId(m.id, g.id)] as const)))
}

/** 开着的、至少勾了一组的插件；没勾的连问都不问 */
export const checkedPlugins = (checked: ReadonlySet<string>) =>
  activePlugins().filter((m) => [...groupsOf(m).values()].some((item) => checked.has(item)))

/** 插件有自己的项目表时用的：和面板认项目同一套，先看 Agent 传的 project，没传按目录 */
function pickRoot<T extends { id: string; name: string; root: string }>(
  c: ExtSourceAsk,
  list: readonly T[],
): NearRoot<T> {
  if (!c.want) return nearRoot(c.session.cwd, list, { win: WIN, home: homedir() })
  const hit = byName(c.want, list, { win: WIN })
  if (hit) return { hit, how: 'inside' }
  return list.length ? { many: [...list] } : { none: true }
}

/** 问插件用的「这一轮」：外面没有面板的一轮，能给的只有这些 */
const runOf = (c: ExtSourceAsk): PluginRun => ({
  taskId: c.session.id,
  ...(c.project && { projectId: c.project.id }),
  cwd: c.session.cwd,
  mode: 'agent',
  conversation: false,
  skills: [],
  agentName: `${c.session.cliName}（面板外）`,
  dryRun: false,
  // 用法说明只在列清单时要：调用时按续接算，插件不用每次重写一遍
  resume: !!c.only,
  origin: { kind: 'external', cli: c.session.cli, cliName: c.session.cliName },
  ...(c.want && { project: c.want }),
  pickRoot: (list) => pickRoot(c, list),
})

async function idsOf(c: ExtSourceAsk): Promise<Set<string>> {
  const ids = checkedPlugins(c.checked).map((m) => m.id)
  if (!c.only) return new Set(ids)
  // 问不出来（能力目录出错）不等于没有：照样去问它，不然清单里列着、一调就说没开放
  const has = await Promise.all(ids.map(async (id) => (await externalToolNames(id))?.has(c.only!) ?? true))
  return new Set(ids.filter((_, i) => has[i]))
}

export const pluginSource: ExtSource = {
  id: 'plugin-tools',
  async tools(c) {
    const ids = await idsOf(c)
    if (!ids.size) return { tools: [] }
    const groups = new Map(activePlugins().map((m) => [m.id, groupsOf(m)]))
    const blocked: Record<string, string> = {}
    const got = await pluginToolsOutside(runOf(c), ids)
    // 没认出面板项目：插件自己认过的听它的；没认过的和动作一样办，不能不说在哪个项目里就跑起来
    const lost = c.project ? '' : await whichProject(c)
    const tools = got.flatMap(({ pluginId, tools: list, skip, ownProjects }) =>
      list.flatMap((tool) => {
        const item = groups.get(pluginId)?.get(tool.name)
        const x = item && extTool({ owner: pluginId, item, tool, decl: tool.external! })
        if (!x) return []
        const noProject = !c.project && x.needsProject && !ownProjects && !skip
        if (noProject && !lost) return []
        const why = skip?.skip ?? (noProject ? lost : '')
        if (why) blocked[tool.name] = why
        return [x]
      }),
    )
    const hint = got.flatMap((g) => g.hint ?? []).join('\n\n')
    return { tools, blocked, ...(hint && { hint }) }
  },
}
