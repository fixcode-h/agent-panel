/**
 * 面板自己给外面用的工具组（ADR 0114）：查和记项目教训、自建工具、P4 改动归类。
 * 有哪几组、归哪一类在 shared/mounts/panel-groups.ts，形状和插件清单的工具组一样
 */
import { t } from '../../../shared/i18n.ts'
import { knownCategory } from '../../../shared/mounts/categories.ts'
import { toolItemId } from '../../../shared/mounts/items.ts'
import type { MountToolGroup } from '../../../shared/mounts/meta.ts'
import { PANEL_GROUPS, PANEL_ID } from '../../../shared/mounts/panel-groups.ts'
import { levelOf, permsReady } from '../../external/perms.ts'
import { denied } from '../../external/sources/ext-tool.ts'
import { panelDecl } from '../../external/sources/panel-decls.ts'
import type { MountEntry, MountSource } from './source.ts'

function toEntry(g: MountToolGroup): MountEntry {
  const tools = g.tools.filter((name) => {
    const d = panelDecl(name)
    return d && !denied(PANEL_ID, d, levelOf)
  })
  return {
    item: {
      id: toolItemId(PANEL_ID, g.id),
      kind: 'tool',
      category: knownCategory(g.category),
      name: t(g.label),
      desc: g.desc ? t(g.desc) : '',
      source: 'builtin',
      recommend: g.recommend,
      requires: g.requires.map((id) => toolItemId(PANEL_ID, id)),
      tools,
      needsPanel: true,
    },
    viaPanel: true,
  }
}

export const panelToolSource: MountSource = {
  id: 'panel-tools',
  entries: async () => {
    await permsReady()
    return PANEL_GROUPS.map(toEntry)
  },
}
