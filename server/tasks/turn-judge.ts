import { inputIndex } from '../../shared/end-turn.ts'
import type { Task } from '../../shared/schema.ts'
import { taskMap } from '../runtime/task-state.ts'

/**
 * 结束前钩子最近一次为什么拦的（ADR 0049）：一轮结束后的提醒是钩子没问到时的兜底，同一轮里钩子已经为同一件事
 * 拦过、它还是停了，再另开一轮推是重复催，只多花一次 CLI 启动。这时直接按「推满了」留警告、上报父对话。
 * 钩子没装上的 CLI 这里没有记录，照旧由轮后提醒推
 */
interface Asked {
  /** 拦的是哪件事：计划进度（planProgressKey）或那几个收尾请求（wrapKey），和次数账本同一个键 */
  key: string
  at: string
}

const asked = taskMap<Asked>('tasks.turn-judge 结束前钩子最近一次拦的') // 运行时：只在这一轮结束时用一下，重启后没有就按没问过算

/** 钩子拦下了：记下为哪件事拦的 */
export const noteAsked = (id: string, key: string) => void asked.set(id, { key, at: new Date().toISOString() })

/** 钩子放行了（在等结果、它交代了结束……）：之前拦的那次不再算数，轮后按当时的情况自己判 */
export const clearAsked = (id: string) => void asked.delete(id)

/** 这一轮里钩子为 key 这件事拦过：since 是这一轮的起点；拦过以后又来了新输入的不算（那是新的一轮的事） */
export function askedThisTurn(tk: Pick<Task, 'id' | 'messages'>, key: string, since = ''): boolean {
  const a = asked.get(tk.id)
  if (!a || a.key !== key || a.at < since) return false
  const input = tk.messages[inputIndex(tk.messages)]
  return !input || input.at <= a.at
}
