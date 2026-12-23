/**
 * 对话现在是什么情况的图标：会话栏「状态」和子对话自己那一页的标题栏共用一份判断（shared/tasks/diagnosis.ts）。
 * 以前标题栏只看这一轮答没答完：计划没做完、诊断没走完、改动没合回时画的都是绿勾，旁边「状态」却是黄色提示
 */
import { useMemo } from 'react'
import { CircleAlert, Clock } from 'lucide-react'
import type { Task } from '@shared/schema'
import type { ChildEntry } from '@shared/task'
import { diagnoseTask, type Diagnosis } from '@shared/tasks/diagnosis'
import { withLiveFacts } from '@shared/live/task-live'
import { TaskStatusIcon } from '@/components/tasks/TaskStatusIcon'
import { useWorktreeKey, useWorktrees } from '@/components/tasks/Worktrees'
import { useLive } from '@/lib/live/store'
import { useNow } from '@/lib/useNow'
import { cn } from '@/lib/utils'

/** 这个对话停在哪、为什么：运行时的几项从服务端给的 live 来，独立分支合没合回问 git */
export function useDiagnosis(task: Task, kids?: (ChildEntry & { title: string })[]): Diagnosis {
  // 「已 n 分钟没有新输出」「已运行 3 分钟」要跟着走：半分钟刷一次够了
  const now = useNow(true, 30_000)
  const live = useLive(task)
  // 子对话的改动合没合回要问 git，和状态条的绿勾是同一份结果：点「合并」后几处一起变
  const isolated = !!task.parentTaskId && task.worktree?.state === 'active'
  const branch = useWorktrees(task.id, useWorktreeKey(task), isolated)?.find((x) => x.taskId === task.id)
  return useMemo(
    () => diagnoseTask({ ...withLiveFacts(task, live), branch }, kids, now),
    [task, live, branch, kids, now],
  )
}

/** 停住了（计划没做完、诊断没走完、改动没合回）用提醒图标，不画成转圈——它其实没在动 */
export function StateIcon({ d, task, className }: { d: Diagnosis; task: Task; className?: string }) {
  const { state, headline } = d
  const c = cn('h-4 w-4 shrink-0', className)
  if (state === 'unfinished') return <CircleAlert className={cn(c, 'text-warning')} aria-label={headline} />
  if (state === 'wrapup') return <Clock className={cn(c, 'text-success')} aria-label={headline} />
  const icon =
    state === 'running' || state === 'waiting'
      ? 'running'
      : state === 'needs'
        ? 'waiting'
        : state === 'stopped'
          ? task.stopReason && task.stopReason !== 'user'
            ? 'idle'
            : 'stopped'
          : state
  return <TaskStatusIcon status={task.status} icon={icon} label={headline} className={className} />
}

/** 子对话自己那一页的标题栏、右栏标题栏上的图标 */
export function ChildTitleIcon({ task, className }: { task: Task; className?: string }) {
  return <StateIcon d={useDiagnosis(task)} task={task} className={className} />
}
