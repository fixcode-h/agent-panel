/**
 * 在工具里等后台命令的登记（shared/jobs/inline-wait.ts）：工具交出命令后在这里挂个等待，
 * 命令跑完时 jobs.ts 先问这里有没有人在等——有就把推回时要说的那段话交给等的工具、不再推信；
 * 等到上限还没跑完的撤掉登记，之后照常推回对话。
 */
import type { InlineStop, InlineWaitResult } from '../../shared/host/inline-jobs.ts'

/**
 * 端到端测试把它设成 0（scripts/e2e/harness.mjs）：那些用例要的是「交出去马上返回、结果推回」这条路
 * （等后台命令时切走、宽限不回收……），在工具里等会让它们等不到「停在等结果」的状态
 */
const LIMIT_MS = process.env.AGENT_PANEL_INLINE_JOB_WAIT_MS

interface Pending {
  taskId: string
  want: string[]
  done: { id: string; text: string }[]
  finish: (stop?: InlineStop) => void
}

export function createInlineJobs(
  limitMs = LIMIT_MS === undefined ? Infinity : Number(LIMIT_MS),
  /** CLI 断开（工具超时、进程被停）时已经交给等待的结果没人收：交回调用方照常推回对话，不能丢 */
  lost?: (taskId: string, id: string, text: string) => void,
) {
  const waiters = new Map<string, Pending>()
  return {
    /** 命令跑完：有工具在等就交给它，返回 true（调用方就不再推回对话） */
    claim(id: string, text: string) {
      const w = waiters.get(id)
      if (!w) return false
      waiters.delete(id)
      w.done.push({ id, text })
      if (w.done.length === w.want.length) w.finish()
      return true
    },
    /** 面板要提醒这条命令（很久没输出）：有工具在等就让它带着提醒提前返回，返回 true（调用方不再推信） */
    nudge(id: string, note: string) {
      const w = waiters.get(id)
      if (!w) return false
      w.finish({ why: 'notice', note })
      return true
    },
    /** 这个对话来了要先处理的消息：在等的工具都提前返回，命令接着跑 */
    interrupt(taskId: string) {
      for (const w of new Set(waiters.values())) if (w.taskId === taskId) w.finish({ why: 'message' })
    },
    /** 有没有工具在等这条命令 */
    waiting: (id: string) => waiters.has(id),
    /**
     * 等这几条最多 ms 毫秒，返回期间跑完的（编号 + 结果说明）和提前结束的原因；
     * 没跑完的撤掉登记，留给推回（或下一次等待）
     */
    wait(ids: string[], ms: number, o: { taskId?: string; signal?: AbortSignal } = {}): Promise<InlineWaitResult> {
      const done: { id: string; text: string }[] = []
      ms = Math.min(ms, limitMs)
      if (!(ms > 0)) return Promise.resolve({ done })
      const want = ids.filter((id) => !waiters.has(id))
      if (!want.length) return Promise.resolve({ done })
      return new Promise((resolve) => {
        let over = false
        const onAbort = () => {
          // CLI 已经断开：返回值没人收，等到的结果交回去照常推回
          for (const d of done.splice(0)) lost?.(o.taskId ?? '', d.id, d.text)
          finish({ why: 'cap' })
        }
        const finish = (stop?: InlineStop) => {
          if (over) return
          over = true
          clearTimeout(timer)
          o.signal?.removeEventListener('abort', onAbort)
          for (const id of want) if (waiters.get(id) === pending) waiters.delete(id)
          resolve(stop && done.length < want.length ? { done, stop } : { done })
        }
        const timer = setTimeout(() => finish({ why: 'cap' }), Math.min(ms, 2 ** 31 - 1))
        const pending: Pending = { taskId: o.taskId ?? '', want, done, finish }
        for (const id of want) waiters.set(id, pending)
        if (o.signal?.aborted) onAbort()
        else o.signal?.addEventListener('abort', onAbort)
      })
    },
  }
}
