/**
 * 开着的插件带的工具组（清单的 mount.tools，ADR 0113、0114）。
 * external：插件自己带主机，面板没开也能用（GPT 生图），条目和凭据从 server/mcp-library/external.ts 的登记处取；
 * entry：经面板的对外入口（server/external/），不各写一条，工具自己写了 external 的才放得出去
 */
import { t } from '../../../shared/i18n.ts'
import { knownCategory } from '../../../shared/mounts/categories.ts'
import { pluginOfItem, toolItemId, type MountItem } from '../../../shared/mounts/items.ts'
import type { MountToolGroup } from '../../../shared/mounts/meta.ts'
import { activePlugins, type PluginManifest } from '../../../shared/plugins/index.ts'
import { levelOf, permsReady } from '../../external/perms.ts'
import { denied, givable, outsideName } from '../../external/sources/ext-tool.ts'
import { externalEntryName, externalServer, onExternalMcp, releaseExternal } from '../../mcp-library/external.ts'
import { externalDecls, onPluginsChange } from '../../plugins/runtime.ts'
import { refreshMounts } from '../index.ts'
import type { MountEntry, MountSource } from './source.ts'

/** 这一组现在有哪些工具、用不用得了 */
type Usable = Pick<MountItem, 'tools' | 'blocked'>

/**
 * 插件没跑起来时不标「用不了」：面板刚启动时都还没跑起来，标了就会把已经挂着的撤掉、等它跑起来又写回去，
 * 而经入口的没有单独的凭据，plan.ts 的 holdMounted 认不出它是挂着的
 */
async function viaEntry(m: PluginManifest, g: MountToolGroup): Promise<Usable> {
  // 页面上写外面看到的名字：动作 table.list 在外面叫 table_list
  const all = g.tools.map(outsideName)
  const decls = await externalDecls(m.id)
  if (!decls) return { tools: all }
  // 一个都没有：是还不会对外的旧版；有别的组能用、这一组一个都没有：还没放开
  if (!decls.size) return { tools: all, blocked: 'plugin-old' }
  const open = all.filter((name) => decls.has(name) && givable(decls.get(name)!))
  if (!open.length) return { tools: all, blocked: 'later' }
  return { tools: open.filter((name) => !denied(m.id, decls.get(name)!, levelOf)) }
}

async function toEntry(m: PluginManifest, g: MountToolGroup): Promise<MountEntry> {
  const source = `plugin:${m.id}`
  const external = g.via === 'external'
  const name = external ? externalEntryName(source) : undefined
  // external 没登记：插件还没跑起来、起不来，或者是还不会登记的旧版
  const { tools, blocked }: Usable = external
    ? { tools: g.tools, ...(!name && { blocked: 'plugin-old' }) }
    : await viaEntry(m, g)
  return {
    item: {
      id: toolItemId(m.id, g.id),
      kind: 'tool',
      category: knownCategory(g.category),
      name: t(g.label),
      desc: g.desc ? t(g.desc) : '',
      source: 'plugin',
      from: t(m.name),
      recommend: g.recommend,
      ...(g.unlessNative && { unlessNative: g.unlessNative }),
      requires: g.requires.map((id) => toolItemId(m.id, id)),
      ...(tools?.length && { tools }),
      ...(!external && { needsPanel: true }),
      ...(blocked && { blocked }),
    },
    ...(external
      ? {
          serverName: name ?? g.id,
          server: async ({ cliName, client, peek }) =>
            externalServer(source, { name: t('{cli} · 本机', { cli: cliName }), client, peek }),
          release: async (client) => releaseExternal(source, client),
        }
      : { viaPanel: true }),
  }
}

export const pluginToolSource: MountSource = {
  id: 'plugin-tools',
  entries: async () => {
    await permsReady()
    return Promise.all(activePlugins().flatMap((m) => (m.mount?.tools ?? []).map((g) => toEntry(m, g))))
  },
  releaseGone(itemId, client) {
    const plugin = pluginOfItem(itemId)
    if (plugin) releaseExternal(`plugin:${plugin}`, client)
    return !!plugin
  },
}

// 插件跑起来了、停了、入口登记上了（面板启动、插件更新、重新打开）：能带的那几组跟着变
onExternalMcp(() => void refreshMounts())
onPluginsChange(() => void refreshMounts())
