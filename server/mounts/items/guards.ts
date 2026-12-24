/** 三个自动保护（ADR 0115）：叫什么、默认勾不勾在 shared/mounts/guards.ts，写进配置的钩子在 ../dir/guard-hooks.ts */
import { MOUNT_GUARDS, type MountGuard } from '../../../shared/mounts/guards.ts'
import { guardItemId } from '../../../shared/mounts/items.ts'
import type { MountEntry, MountSource } from './source.ts'

const toEntry = (g: MountGuard): MountEntry => ({
  item: {
    id: guardItemId(g.id),
    kind: 'hook',
    category: 'guard',
    name: g.label(),
    desc: g.desc(),
    source: 'builtin',
    recommend: g.recommend,
    requires: [],
    needsPanel: true,
  },
  guard: g.id,
})

export const guardSource: MountSource = { id: 'guards', entries: async () => MOUNT_GUARDS.map(toEntry) }
