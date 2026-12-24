/**
 * 导出时还在跑的轮次（从 export.ts 拆出）：按导出这一刻结算用量和工具输出字数（和 endTurn 同一套），
 * 状态记成面板停的。只改状态的话，这一轮的用量在导出里全是 0（2026-11-29 实跑分析 3.6）
 */
import type { Task } from '../schema.ts'
import { toolChars, turnStats } from '../task.ts'

type Turn = Task['turns'][number]

/**
 * 保活的对话答完了、停在等下一句（awaitingUser，CLI 报过这一轮完成且晚于最后一条用户消息）：
 * 这时导出不算「被面板停下」。记成停止的话导出和报告里写着「没有正常结束：面板停止」，
 * 看着像对话被莫名终止了（2026-12-11 Codex 实跑导出）。和引擎收掉保活进程时的判断（shared/run/answered.ts 的 answeredAll）一致
 */
export function answeredIdle(task: Pick<Task, 'status' | 'awaitingUser' | 'working' | 'turnDoneAt' | 'messages'>) {
  if (task.status !== 'running' || !task.awaitingUser || task.working) return false
  const done = Date.parse(task.turnDoneAt ?? '')
  if (!Number.isFinite(done)) return false
  const lastAsk = [...task.messages].reverse().find((m) => m.role === 'user')
  return !lastAsk?.at || done >= Date.parse(lastAsk.at)
}

export function exportedTurn(task: Task, x: Turn, now: Date, at: string): Turn {
  if (x.status !== 'running') return x
  const done = answeredIdle(task)
  return {
    ...x,
    ...turnStats(task, x, now.getTime()),
    ...(x.sources && { sources: { ...x.sources, tools: toolChars(task, x) } }),
    status: done ? ('done' as const) : ('stopped' as const),
    endedAt: x.endedAt || at,
    end: done ? ('done' as const) : ('panel' as const),
  }
}
