import type { Task, TaskMessage } from '../schema.ts'

type Said = Partial<Pick<Task, 'turnDoneAt'>> & { messages: Pick<TaskMessage, 'role' | 'at'>[] }

/** 用户（或者父对话）交代的最后一条要求 */
export const lastAsk = <M extends Pick<TaskMessage, 'role'>>(messages: M[] | undefined): M | undefined =>
  [...(messages ?? [])].reverse().find((m) => m.role === 'user')

/**
 * 被停下时这一轮其实已经答完了没有：保活的进程回复完停在等下一句，之后被停止、换 CLI、父对话结束而收掉，
 * 这时 CLI 已经报过这一轮完成（turnDoneAt），而且晚于最后一条用户消息，就算正常结束，不能记成被打断。
 */
export function answeredAll(task: Said, turn: { startedAt: string }) {
  const done = Date.parse(task.turnDoneAt ?? '')
  if (!Number.isFinite(done) || done < Date.parse(turn.startedAt)) return false
  const ask = lastAsk(task.messages)
  return !ask?.at || done >= Date.parse(ask.at)
}
