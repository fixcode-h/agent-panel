/**
 * 任务列表里的一行什么时候算变了。服务端（server/tasks/page-feed.ts）按它决定要不要马上让页面重拉列表，
 * 页面（web/src/lib/data.tsx）按它决定这一行沿不沿用原来的对象，两边用同一份，免得一边认为没变、另一边等着它推
 */
import type { Task } from '../schema.ts'
import { askedAt } from '../task.ts'
import { helpersWorking } from '../tasks/helpers.ts'

/** 页面事件流上 `tasks` 事件的数据 */
export interface TasksChanged {
  /** 只有更新时间变了（对话在输出，每存一次盘都变）：没有新状态要显示，页面在后台时先记着，回到前台再拉 */
  minor: boolean
}

/**
 * 一行里除了更新时间以外会变的东西：标题、状态、归档、置顶、有没有新的一轮、在等谁……
 * 侧栏、项目首页、系统通知都看这些，变了要马上到页面；更新时间单独比，因为流式输出时它一直在变。
 * 运行时状态（live）不在这里：它单独推
 */
export const taskRowKey = (t: Task) =>
  [
    t.id,
    t.status,
    t.working,
    t.awaitingUser,
    t.prewarming,
    t.archived,
    t.pinned,
    t.projectId,
    t.parentTaskId,
    t.title,
    t.turnDoneAt,
    t.turnSeenAt,
    askedAt(t),
    helpersWorking(t),
    t.worktree?.state,
    t.child?.parentAsks?.length,
    // 在等确认的是哪几条：换了一条也要通知
    (t.requests ?? []).map((r) => r.id).join(','),
  ]
    // 没有这个字段和它是 false、空串是一回事
    .map((x) => x || '')
    .join('|')
