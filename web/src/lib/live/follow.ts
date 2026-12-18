/**
 * 对话这一轮是不是在跑：对话页（components/tasks/view/use-task-load.ts）给输入框、「/」动作用。
 * 放在这里是因为界面上的对话状态只在 lib / shared 的工具函数里拼，组件不直接读 status
 */
import type { Task } from '@shared/schema'

export function taskRunning(task: Task | null | undefined) {
  return task?.status === 'running'
}
