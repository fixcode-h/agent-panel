import type { Task } from '../../shared/schema.ts'
import { taskLiveOf, type TaskLive } from '../../shared/live/task-live.ts'
import { reapLostJobs, uiJobs } from '../background.ts'
import { pluginTaskJobs } from '../plugins/plugin-tasks.ts'
import { liveUrls } from '../bg/url.ts'
import { taskCliAlive } from '../exec/process.ts'
import { log } from '../log.ts'
import type { TasksScope } from './scope.ts'
import type { ChildCounts as ScanCounts } from '../../shared/children/row.ts'

/** 交给界面的任务：记录本身加上 live（运行时状态） */
export type TaskWithLive = Task & { live: TaskLive }

/** 名下子对话的计数（server/tasks/children/count.ts 的 childCountsOf，结果按 1 秒缓存） */
type ChildCounts = (
  parentId: string,
) => Promise<{ working: number; cli: number; needs: number; runs: number; runNeeds: number }>

/** 调用方刚扫好的一份计数（shared/children/row.ts 的 childCountsScan）：列表接口用它，不读 1 秒缓存 */
type FreshCounts = (parentId: string) => ScanCounts

/**
 * 对话的运行时状态只在这里算（重构文档第 1 条）：进程登记、后台命令、名下子对话的计数，
 * 再经 shared/live/task-live.ts 的 taskLiveOf 得出 state。列表、详情、实时推送、全局事件流都调这一处，
 * 不在各个路由里各往 Task 上叠字段。
 */
export function createLive(sc: TasksScope, childCounts: ChildCounts) {
  async function waitedBy(id: string): Promise<Pick<TaskLive, 'waitedBy'>> {
    const list = await sc.convWatch.waitersOf(id)
    return list.length ? { waitedBy: list } : {}
  }

  async function liveOf(task: Task, fresh?: FreshCounts): Promise<TaskLive> {
    const f = fresh?.(task.id)
    const kids = f
      ? {
          working: f.childrenWorking,
          cli: f.childrenCli,
          needs: f.childrenNeeds,
          runs: f.runsWorking,
          runNeeds: f.runsNeeds,
        }
      : await childCounts(task.id)
    // 子对话页只冒泡后代在等你的个数（它下面还有孙对话时也要显示「等你处理」）；
    // 在跑的子对话数、CLI 数只给顶层对话（和以前列表、详情带的口径一样）
    const top = !task.parentTaskId
    const bg = sc.background.list(task.id)
    const urls = liveUrls(bg)
    return taskLiveOf(task, {
      cliAlive: taskCliAlive(task.id),
      // 插件在这个对话上跑的活（出图、切图）和后台命令一起列、一起算「等结果」（插件接口 23）
      jobs: [...uiJobs(bg), ...pluginTaskJobs(task.id)],
      ...(urls.length ? { urls } : {}),
      childrenWorking: top ? kids.working : 0,
      childrenCli: top ? kids.cli : 0,
      childrenNeeds: kids.needs,
      // 名下的工作流运行（不是子对话）：在跑的算「工作流执行中」，等你确认的算「等你处理」；没有时不带
      ...(kids.runs ? { runsWorking: kids.runs } : {}),
      ...(kids.runNeeds ? { runsNeeds: kids.runNeeds } : {}),
      // 在等它的对话（ADR 0098）：等待服务按被等对象建了索引，查一下不扫全部对话
      ...(await waitedBy(task.id)),
    })
  }

  /** 交给界面的任务带上 live：运行时字段只在 live 里，任务记录本身不带（见 shared/live/task-live.ts） */
  async function withLive(task: Task): Promise<TaskWithLive> {
    // 面板上次被强杀、崩溃时还没结束的后台命令：记录跟着进程没了，那一行收口成「结果丢失」，不永远转圈
    if (reapLostJobs(task, sc.background.known, sc.background.lostNote)) {
      task.updatedAt = new Date().toISOString()
      const e = sc.live.get(task.id)
      if (e) e.rev++
      await sc.store
        .update(task.id, task)
        .catch((err) =>
          log.warn('background', '收口丢失的后台命令失败', { task: task.id, error: (err as Error).message }),
        )
    }
    return { ...task, live: await liveOf(task) }
  }

  return { liveOf, withLive }
}
