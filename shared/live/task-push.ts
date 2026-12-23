/**
 * 对话实时推送的数据结构（服务端 server/tasks/push/，网页 web/src/lib/live/task-watch.ts）。
 * 推送走页面事件流 /api/app/events 那一条连接，登记和撤销的接口在 shared/api-contract/task-push.ts
 */
import type { Task, TaskMessage } from '../schema.ts'
import type { TaskLive } from './task-live.ts'

/** 任务本身（不含消息），带上当下的运行时状态 */
export type TaskPushMeta = Omit<Task, 'messages'> & { live?: TaskLive }

export type TaskPush =
  /** 整份：手上没有能接着补的版本，或者有消息被删掉了 */
  | { kind: 'full'; rev: string; task: Task & { live?: TaskLive } }
  /** 增量：新增和变化了的消息；total 是合完以后该有的条数，对不上就是漏了 */
  | { kind: 'patch'; rev: string; meta: TaskPushMeta; messages: TaskMessage[]; total: number }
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
