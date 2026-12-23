/**
 * 设置页要的几份视图：服务端接口调这一份（「几条路的状态」是本机才有的事实，由服务端另给）
 */
import { CAPABILITIES } from '../capability-router/capabilities.ts'
import type { CapabilityId } from '../capability-router/types.ts'
import type { CallPage, CapabilityView } from '../api-contract/tool-gateway.ts'
import { filterCalls, type CallQuery } from './stats.ts'
import type { CallRecord } from './types.ts'

/**
 * 设置「工具路由」页列的能力：只列有几条路可选的（调用方按本机事实给 routes，没有路的返回 undefined），
 * 次数按最近的记录算
 */
export function capabilityViews(
  records: CallRecord[],
  routes: (id: CapabilityId) => CapabilityView['routes'] | undefined,
): CapabilityView[] {
  return CAPABILITIES.flatMap((c) => {
    const list = routes(c.id)
    if (!list) return []
    return [
      {
        id: c.id,
        label: c.label(),
        summary: c.summary?.() ?? '',
        routes: list,
        calls: records.filter((r) => r.capability === c.id).length,
      },
    ]
  })
}

/** 列调用记录：筛选、分页，附上记录里出现过的对话 */
export function callPage(records: CallRecord[], q: CallQuery): CallPage {
  const { items, total } = filterCalls(records, q)
  const offset = Math.max(0, q.offset ?? 0)
  const seen = new Map<string, string>()
  for (const r of records) if (!seen.has(r.taskId)) seen.set(r.taskId, r.taskTitle)
  return {
    items,
    total,
    offset,
    hasMore: offset + items.length < total,
    tasks: [...seen].map(([id, title]) => ({ id, title })),
  }
}

/** 查询参数 → CallQuery（服务端同一份读法） */
export function callQueryOf(get: (k: string) => string | undefined | null): CallQuery {
  const num = (k: string) => {
    const v = Number(get(k))
    return Number.isFinite(v) && get(k) ? v : undefined
  }
  return {
    taskId: get('taskId') || undefined,
    decision: get('decision') || undefined,
    capability: get('capability') || undefined,
    q: get('q') || undefined,
    offset: num('offset'),
    limit: num('limit'),
  }
}
