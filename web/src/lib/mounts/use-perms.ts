import { mountsContract as K } from '@shared/api-contract/mounts'
import type { PermRow } from '@shared/external/perms'
import type { PermLevel } from '@shared/mounts/meta'
import { call } from '@/lib/api/call'
import { useQueuedResource } from '@/lib/api/use-queued-resource'

/** 「外面能做什么」的全部行和改它的操作。插件开关、别的标签页改了跟着通知重取，不轮询 */
export function usePerms() {
  const { data, error, latest, show, send } = useQueuedResource<{ rows: PermRow[] }>(() => call(K.perms), {
    changed: 'mounts',
  })
  const set = (row: PermRow, level: PermLevel) => {
    const cur = latest.current
    if (!cur) return
    show({ rows: cur.rows.map((r) => (r.id === row.id ? { ...r, level } : r)) })
    // 选回默认的那一档就不存：以后默认变了跟着变
    void send(() => call(K.setPerm, { body: { id: row.id, level: level === row.default ? null : level } }))
  }
  return { rows: data?.rows, error, set }
}
