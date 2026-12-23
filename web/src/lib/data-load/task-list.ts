/** 全局任务列表（侧栏、项目首页、标签页计数共用）怎么跟着接口和实时推送更新 */
import type { Task } from '@shared/schema'
import { taskDeleted, taskSummary } from '@shared/task'
import { taskRowKey } from '@shared/live/task-row'

/**
 * 任务摘要里列表和侧栏会用到的字段（shared/live/task-row.ts，和服务端决定推不推的是同一份）：
 * 这些没变时沿用原来的对象和数组，所有 useData() 的消费者就不用跟着重渲染。
 * 运行时状态（state、CLI 存活、子对话计数）不在这里比：它们在 live-store 里单独存、单独通知
 */
const sameTask = (a: Task, b: Task) => a.updatedAt === b.updatedAt && taskRowKey(a) === taskRowKey(b)

/** 重新拉来的整份列表：只把真正变了的任务换掉；整份列表没变时连数组都不换 */
export function mergeTasks(cur: Task[], next: Task[]) {
  const sameOrder = cur.length === next.length && cur.every((x, i) => x.id === next[i].id && sameTask(x, next[i]))
  if (sameOrder) return cur
  const before = new Map(cur.map((x) => [x.id, x]))
  return next.map((x) => {
    const old = before.get(x.id)
    return old && sameTask(old, x) ? old : x
  })
}

/**
 * 一个对话的新样子（接口返回的、打开着的对话实时推来的）放进列表。只存摘要：完整任务带全部对话，
 * 原样放进来的话摘要没变时会一直沿用这份，整段对话（几 MB）就跟着列表常驻内存，切走对话也不释放
 */
export function upsertRow(list: Task[], full: Task) {
  const i = list.findIndex((x) => x.id === full.id)
  // 进了回收站的不在列表里：别处删掉正开着的对话时，实时推送会把它最后的样子也送来，放进去侧栏那一行就又冒出来
  if (taskDeleted(full)) return i < 0 ? list : list.filter((x) => x.id !== full.id)
  // 运行时状态（live）在 api 层已经取下放进 live-store，这里只换任务记录
  const t = taskSummary(full)
  if (i < 0) return [...list, t]
  // 摘要没变时沿用原数组：流式输出期间每 200ms 来一次，不能每次都让侧栏重算
  if (sameTask(list[i], t)) return list
  const next = list.slice()
  next[i] = t
  return next
}
