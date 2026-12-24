import type { Task } from '@shared/schema'
import { mergedBackText } from '@shared/turn/merged-back'
import { useNav } from '@/lib/data'
import { taskRoute } from '@/lib/mini-task'

/**
 * 子对话已经合回父对话的改动要到父对话里撤（shared/turn/merged-back.ts）：按钮、菜单上写的那句话，和点了去父对话。
 * 子对话开在父对话的右栏里时父对话就在旁边，没处可跳：不给 open，按钮画成点不了的
 */
export function useParentUndo(task: Partial<Pick<Task, 'projectId' | 'parentTaskId'>>) {
  const { go, route } = useNav()
  const id = task.parentTaskId
  const beside = route.sub === id || route.id === id
  return {
    text: mergedBackText(),
    open: id && !beside ? () => go(taskRoute({ id, projectId: task.projectId })) : undefined,
  }
}
