import type { Task } from '../../../shared/schema.ts'
import type { TaskMetaChange, TaskPushMeta } from '../../../shared/live/task-push.ts'

/** 任务本身推给页面时是什么样：下一次只推和它不同的字段（子任务按条比） */
export interface MetaSeen {
  /** 顶层字段名 → 序列化后的内容（steps 单独放下面） */
  fields: Map<string, string>
  steps: { id: string; json: string }[]
}

type Steps = Task['steps']

/** 没有值的字段（undefined）推过去也是没有，按不在算 */
const textOf = (v: unknown) => JSON.stringify(v) as string | undefined

/** 记下「页面手上的任务本身是这样」 */
export function seeMeta({ steps, ...rest }: TaskPushMeta): MetaSeen {
  const fields = new Map<string, string>()
  for (const [k, v] of Object.entries(rest)) {
    const json = textOf(v)
    if (json !== undefined) fields.set(k, json)
  }
  return { fields, steps: steps.map((x) => ({ id: x.id, json: JSON.stringify(x) })) }
}

/**
 * 只有在原来的后面加、或者就地改，才能按 id 逐条补；删了、挪了位置、编号有重复的整份重发，不猜着拼。
 * 返回 null 就是要整份重发
 */
function changedSteps(old: MetaSeen['steps'], now: MetaSeen['steps'], steps: Steps): Steps | null {
  if (now.length < old.length || old.some((x, i) => x.id !== now[i].id)) return null
  if (new Set(now.map((x) => x.id)).size !== now.length) return null
  return steps.filter((_, i) => old[i]?.json !== now[i].json)
}

/** 和页面手上的比，变了哪些；一样就返回 null。seen 在这里就改成新的（见 source.ts 的 nextPacket） */
export function metaChange(seen: MetaSeen, meta: TaskPushMeta): TaskMetaChange | null {
  const now = seeMeta(meta)
  const set: Record<string, unknown> = {}
  for (const [k, json] of now.fields) if (seen.fields.get(k) !== json) set[k] = meta[k as keyof TaskPushMeta]
  const unset = [...seen.fields.keys()].filter((k) => !now.fields.has(k))
  const steps = changedSteps(seen.steps, now.steps, meta.steps)
  if (!steps) set.steps = meta.steps
  seen.fields = now.fields
  seen.steps = now.steps
  if (!Object.keys(set).length && !unset.length && !steps?.length) return null
  return { set: set as Partial<TaskPushMeta>, unset, steps: steps ?? [] }
}
