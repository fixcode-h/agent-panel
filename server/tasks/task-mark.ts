import type { Task } from '../../shared/schema.ts'
import { activePlan } from '../../shared/plan/index.ts'

/**
 * 一次写回之后对话的几个要点，给「前后两次写回之间发生了什么」的判断用（server/hooks/notify.ts）。
 * 内存里同一个对话只有一份、处处就地改（见 held.ts），上一次写回的对象到下一次时已经是新的样子了，
 * 拿它比不出计划做完了哪一步、确认请求多没多；所以每次写回后把要比的几样记成普通值
 */
export interface TaskMark {
  turnDoneAt: string
  status: Task['status']
  awaitingUser: boolean
  requests: number
  /** 子对话请父对话收尾：在等着时是它写的说明，没在等是 null */
  wrapRequest: string | null
  /** 计划里做完的步骤（只看最新一份计划，按标题记，重排后也认得出） */
  doneSteps: string[]
}

export const taskMark = (
  tk: Pick<Task, 'turnDoneAt' | 'status' | 'awaitingUser' | 'requests' | 'child' | 'plans'>,
): TaskMark => ({
  turnDoneAt: tk.turnDoneAt ?? '',
  status: tk.status,
  awaitingUser: !!tk.awaitingUser,
  requests: tk.requests?.length ?? 0,
  wrapRequest: tk.child?.wrapRequest?.state === 'requested' ? (tk.child.wrapRequest.note ?? '') : null,
  doneSteps: (activePlan(tk)?.steps ?? []).filter((s) => s.status === 'done').map((s) => s.title),
})
