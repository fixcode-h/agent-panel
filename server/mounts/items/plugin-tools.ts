/**
 * 开着的插件带的工具组（清单的 mount.tools，ADR 0113）。
 * external：插件自己带主机，面板没开也能用（GPT 生图），条目和凭据从 server/mcp-library/external.ts 的登记处取；
 * entry：要经面板的对外入口，还没接上，先灰着。
 */
import { t } from '../../../shared/i18n.ts'
import { knownCategory } from '../../../shared/mounts/categories.ts'
import { pluginOfItem, toolItemId, type ItemBlocked } from '../../../shared/mounts/items.ts'
import type { MountToolGroup } from '../../../shared/mounts/meta.ts'
import { activePlugins, type PluginManifest } from '../../../shared/plugins/index.ts'
import { externalEntryName, externalServer, onExternalMcp, releaseExternal } from '../../mcp-library/external.ts'
import { refreshMounts } from '../index.ts'
import type { MountEntry, MountSource } from './source.ts'

function blockedOf(g: MountToolGroup, name: string | undefined): ItemBlocked | undefined {
  if (g.via === 'entry') return 'later'
  // 没登记：插件还没跑起来、起不来，或者是还不会登记的旧版
  return name ? undefined : 'plugin-old'
}

function toEntry(m: PluginManifest, g: MountToolGroup): MountEntry {
  const source = `plugin:${m.id}`
  const external = g.via === 'external'
  const name = external ? externalEntryName(source) : undefined
  const blocked = blockedOf(g, name)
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
      ...(g.tools.length && { tools: g.tools }),
      ...(!external && { needsPanel: true }),
      ...(blocked && { blocked }),
    },
    ...(external && {
      serverName: name ?? g.id,
      server: async ({ cliName, client, peek }) =>
        externalServer(source, { name: t('{cli} · 本机', { cli: cliName }), client, peek }),
      release: async (client) => releaseExternal(source, client),
    }),
  }
}

export const pluginToolSource: MountSource = {
  id: 'plugin-tools',
  entries: async () => activePlugins().flatMap((m) => (m.mount?.tools ?? []).map((g) => toEntry(m, g))),
  releaseGone(itemId, client) {
    const plugin = pluginOfItem(itemId)
    if (plugin) releaseExternal(`plugin:${plugin}`, client)
    return !!plugin
  },
}

// 插件的入口登记上了（面板启动、插件更新、重新打开）：刚才「没跑起来」的那几组现在能带了
onExternalMcp(() => void refreshMounts())
