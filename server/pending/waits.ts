/**
 * 在工具里等结果的登记（ADR 0103 第 3.3 节「一个登记表、一个等待工具」）：后台命令、编译、等别的对话到某状态……
 * 各种没出结果的异步项按自己的 id 挂在这里。结果出来时来源先问这里有没有工具在等——
 * 有就把推回时要说的那段话交给等的工具、不再推信；等到上限还没出结果的撤掉登记，之后照常推回。
 * 哪些项算「还没出结果」由各来源在 ./registry.ts 登记
 */
import type { InlineStop, InlineWaitResult } from '../../shared/host/inline-jobs.ts'

/**
 * 端到端测试把它设成 0（scripts/e2e/harness.mjs）：那些用例要的是「交出去马上返回、结果推回」这条路
 * （等后台命令时切走、宽限不回收……），在工具里等会让它们等不到「停在等结果」的状态
 */
const LIMIT_MS = process.env.AGENT_PANEL_INLINE_JOB_WAIT_MS
/** 出一个回一个（any）时，第一个结果出来后再攒这么久：几秒内一起出的合成一次返回，少一次带整份上下文的请求 */
export const SETTLE_MS = 2000

interface Done {
  id: string
  text: string
  /** CLI 断开、返回值没人收时怎么把这条结果交回去（不写用登记表的 lost） */
  giveBack?: () => void
}

interface Pending {
  taskId: string
  want: string[]
  done: Done[]
  any: boolean
  finish: (stop?: InlineStop) => void
  settle: () => void
}

export interface WaitOptions {
  taskId?: string
  /** CLI 断开（工具超时、进程被停）：返回值没人收，已经等到的结果交回去照常推回 */
  signal?: AbortSignal
  /** 调用方自己不等了（同时在等的另一路先出了结果）：带着已经等到的正常返回 */
  cancel?: AbortSignal
  /** 出一个回一个：第一个结果出来后攒 SETTLE_MS 就返回，不等全部 */
  any?: boolean
  /** 没有要等的项也挂着（只为了被新消息打断、被 cancel 收回）：同时在等引擎里的子任务时用 */
  hold?: boolean
}

export function createPendingWaits(
  limitMs = LIMIT_MS === undefined ? Infinity : Number(LIMIT_MS),
  /** CLI 断开（工具超时、进程被停）时已经交给等待的结果没人收：交回调用方照常推回对话，不能丢 */
  lost?: (taskId: string, id: string, text: string) => void,
  settleMs = SETTLE_MS,
) {
  const waiters = new Map<string, Pending>()
  /** 没有要等的项、只挂着等打断的等待 */
  const holds = new Set<Pending>()
  return {
    /** 结果出来了：有工具在等就交给它，返回 true（调用方就不再推回对话） */
    claim(id: string, text: string, giveBack?: () => void) {
      const w = waiters.get(id)
      if (!w) return false
      waiters.delete(id)
      w.done.push({ id, text, giveBack })
      if (w.done.length === w.want.length) w.finish()
      else if (w.any) w.settle()
      return true
    },
    /** 面板要提醒这一项（很久没输出）：有工具在等就让它带着提醒提前返回，返回 true（调用方不再推信） */
    nudge(id: string, note: string) {
      const w = waiters.get(id)
      if (!w) return false
      w.finish({ why: 'notice', note })
      return true
    },
    /** 这个对话来了要先处理的消息：在等的工具都提前返回，被等的接着跑 */
    interrupt(taskId: string) {
      for (const w of new Set([...waiters.values(), ...holds])) if (w.taskId === taskId) w.finish({ why: 'message' })
    },
    /** 有没有工具在等这一项 */
    waiting: (id: string) => waiters.has(id),
    /**
     * 等这几项最多 ms 毫秒，返回期间出了结果的（id + 结果说明）和提前结束的原因；
     * 没出结果的撤掉登记，留给推回（或下一次等待）
     */
    wait(ids: string[], ms: number, o: WaitOptions = {}): Promise<InlineWaitResult> {
      const done: Done[] = []
      const out = () => done.map(({ id, text }) => ({ id, text }))
      ms = Math.min(ms, limitMs)
      if (!(ms > 0)) return Promise.resolve({ done: [] })
      const want = ids.filter((id) => !waiters.has(id))
      if (!want.length && !o.hold) return Promise.resolve({ done: [] })
      return new Promise((resolve) => {
        let over = false
        let settling: ReturnType<typeof setTimeout> | undefined
        const onAbort = () => {
          // CLI 已经断开：返回值没人收，等到的结果交回去照常推回
          for (const d of done.splice(0)) (d.giveBack ?? (() => lost?.(o.taskId ?? '', d.id, d.text)))()
          finish({ why: 'cap' })
        }
        const onCancel = () => finish()
        const finish = (stop?: InlineStop) => {
          if (over) return
          over = true
          clearTimeout(timer)
          clearTimeout(settling)
          o.signal?.removeEventListener('abort', onAbort)
          o.cancel?.removeEventListener('abort', onCancel)
          for (const id of want) if (waiters.get(id) === pending) waiters.delete(id)
          holds.delete(pending)
          // 全部等到了就不带原因；只挂着等打断的（want 为空）原因照带，调用方靠它知道是被新消息叫回来的
          resolve(stop && (done.length < want.length || !want.length) ? { done: out(), stop } : { done: out() })
        }
        const timer = setTimeout(() => finish({ why: 'cap' }), Math.min(ms, 2 ** 31 - 1))
        const pending: Pending = {
          taskId: o.taskId ?? '',
          want,
          done,
          any: !!o.any,
          finish,
          settle: () => (settling ??= setTimeout(() => finish(), settleMs)),
        }
        for (const id of want) waiters.set(id, pending)
        if (!want.length) holds.add(pending)
        if (o.signal?.aborted) onAbort()
        else if (o.cancel?.aborted) onCancel()
        else {
          o.signal?.addEventListener('abort', onAbort)
          o.cancel?.addEventListener('abort', onCancel)
        }
      })
    },
  }
}

export type PendingWaits = ReturnType<typeof createPendingWaits>
