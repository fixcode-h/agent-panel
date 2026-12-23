/**
 * 对话实时推送的数据结构，和页面把增量合到手上那份的算法（服务端 server/tasks/push/，网页 web/src/lib/task-stream.ts）。
 * 推送走页面事件流 /api/app/events 那一条连接，登记和撤销的接口在 shared/api-contract/task-push.ts
 */
import type { Task, TaskMessage } from '../schema.ts'
import type { TaskLive } from './task-live.ts'

/** 任务本身（不含消息），带上当下的运行时状态 */
export type TaskPushMeta = Omit<Task, 'messages'> & { live?: TaskLive }

/**
 * 任务本身变了哪些。任务信息里有每个子任务的要求和输出、每一轮的记录，派过几十个子任务的对话有几百 KB，
 * 而流式输出时每 0.2 秒真正变的常常只有 updatedAt，所以按顶层字段只发变了的
 */
export interface TaskMetaChange {
  /** 变了的顶层字段，整个字段给新值 */
  set: Partial<TaskPushMeta>
  /** 去掉了的顶层字段 */
  unset: string[]
  /** 变了的和新加的子任务，按 id 对（有删掉、挪位置的就不用它，整份 steps 放在 set 里） */
  steps: Task['steps']
}

export type TaskPush =
  /** 整份：手上没有能接着补的版本，或者有消息被删掉了 */
  | { kind: 'full'; rev: string; task: Task & { live?: TaskLive } }
  /**
   * 增量：新增和变化了的消息；total 是合完以后该有的条数，对不上就是漏了。
   * meta 是任务本身的整份，只在登记后的第一包给（服务端不知道页面手上那份的字段是什么样），之后都是 change
   */
  | ({ kind: 'patch'; rev: string; messages: TaskMessage[]; total: number } & (
      { meta: TaskPushMeta; change?: undefined } | { meta?: undefined; change: TaskMetaChange }
    ))
  /** 对话没了，不会再推 */
  | { kind: 'gone' }
  /** 服务端这边读对话出错、推送停了：页面过一会儿带着手上的版本重新登记 */
  | { kind: 'error'; error: string }

export type TaskPatchPush = Extract<TaskPush, { kind: 'patch' }>

/**
 * 事件流上的事件名：每个登记一个名字，同一个页面开着几个对话时浏览器直接按名字分给各自的监听，
 * 不用每处都把别人的大包解析一遍
 */
export const taskPushEvent = (sub: string) => `task:${sub}`

/** 按 id 替换或追加，没有要改的就原样返回（同一个数组），没变的那些也还是原来的对象 */
function upsertById<T extends { id: string }>(old: T[], changed: T[]): T[] {
  if (!changed.length) return old
  const list = old.slice()
  // 流式输出时增量几乎都是最后一两条：先从尾部找，找不到再建全量索引。
  // 以前每个增量（每 200ms 一次）都给全部消息建一次 Map，长对话里白白 O(全部消息)
  let map: Map<string, number> | undefined
  const find = (id: string) => {
    for (let i = list.length - 1, n = 0; i >= 0 && n < 8; i--, n++) if (list[i].id === id) return i
    map ??= new Map(list.map((x, i) => [x.id, i]))
    return map.get(id)
  }
  for (const x of changed) {
    const i = find(x.id)
    if (i === undefined) {
      map?.set(x.id, list.length)
      list.push(x)
    } else list[i] = x
  }
  return list
}

/**
 * 把一包增量合到手上那份任务上。没变的字段、子任务、消息都沿用原来的对象：
 * 界面上按它们记忆的部分（子任务列表、每一轮的统计）不会跟着每 0.2 秒重算一遍
 */
export function applyTaskPatch(task: Task, p: Pick<TaskPatchPush, 'meta' | 'change' | 'messages'>): Task {
  const messages = upsertById(task.messages, p.messages)
  if (p.meta) return { ...p.meta, messages } as Task
  if (!p.change) return { ...task, messages }
  const { set, unset, steps } = p.change
  const next = { ...task, ...set, messages } as Task
  for (const k of unset) delete (next as unknown as Record<string, unknown>)[k]
  if (steps.length) next.steps = upsertById(next.steps, steps)
  return next
}
