/**
 * 导出时还在跑的轮次（从 export.ts 拆出）：按导出这一刻结算用量和工具输出字数（和 endTurn 同一套），
 * 状态记成面板停的。只改状态的话，这一轮的用量在导出里全是 0（2026-11-29 实跑分析 3.6）
 */
import type { Task } from '../schema.ts'
import { toolChars, turnStats } from '../task.ts'

type Turn = Task['turns'][number]

export function exportedTurn(task: Task, x: Turn, now: Date, at: string): Turn {
  if (x.status !== 'running') return x
  return {
    ...x,
    ...turnStats(task, x, now.getTime()),
    ...(x.sources && { sources: { ...x.sources, tools: toolChars(task, x) } }),
    status: 'stopped' as const,
    endedAt: x.endedAt || at,
    end: 'panel' as const,
  }
}
