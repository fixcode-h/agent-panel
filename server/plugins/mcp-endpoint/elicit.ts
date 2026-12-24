import { randomUUID } from 'node:crypto'
import type { RpcMessage } from './rpc.ts'

/**
 * 在客户端那边弹窗问用户（MCP 的 elicitation，ADR 0114）：空表单，两家都直接给出允许 / 拒绝。
 * 弹得出来弹不出来不能看客户端声明的能力：claude -p、codex exec 也声明支持，实测是 0 秒内自己回 cancel；
 * Codex 从不询问又开着完全访问时自己回的还是 accept。所以结果里带用了多少毫秒，由调用方判断
 */
export type ElicitResult =
  | { how: 'accept' | 'decline' | 'cancel'; ms: number }
  /**
   * 到点没人点：已经发过 notifications/cancelled。Claude Code 收到就收窗口；Codex 0.180 要等这一轮结束才收，
   * 但之后再点也不会答回来，所以话只能说「作废了」，不能说「窗口收起来了」
   */
  | { how: 'timeout' }
  /** 事件流断了，或者这次调用不用问了（作业被取消） */
  | { how: 'gone' }

/** 一条事件流上的弹窗 */
export interface ElicitChannel {
  /** signal 中止：不用问了，把窗口收掉，结果是 gone */
  ask: (message: string, timeoutMs: number, signal?: AbortSignal) => Promise<ElicitResult>
  /** 客户端 POST 来的「没有 method、有 id」的消息：认领了返回 true，http.ts 回 202 */
  settle: (msg: RpcMessage) => boolean
  /** 不会再有回答了：开着的窗口全部收掉，按 gone 结束 */
  close: () => void
}

/** 发出去的请求 id 用 `ap-<uuid>`：一个 CLI 进程里会先后接上好几次面板，id 重了会把旧窗口的回答当成新的 */
export function createElicit(send: (msg: unknown) => void): ElicitChannel {
  const open = new Map<string, { end: (r: ElicitResult) => void; since: number }>()
  let closed = false

  /** 客户端不知道我们不等了，每种都要说一声，不然窗口一直留着、点了也没人收 */
  const dismiss = (id: string, reason: string, how: 'timeout' | 'gone') => {
    const w = open.get(id)
    if (!w) return
    send({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: id, reason } })
    w.end({ how })
  }

  return {
    ask(message, timeoutMs, signal) {
      if (closed || signal?.aborted) return Promise.resolve({ how: 'gone' })
      const id = `ap-${randomUUID()}`
      return new Promise((resolve) => {
        const drop = () => dismiss(id, '不用再问了', 'gone')
        const timer = setTimeout(() => dismiss(id, '等太久没有回应', 'timeout'), timeoutMs)
        signal?.addEventListener('abort', drop, { once: true })
        open.set(id, {
          since: performance.now(),
          end: (r) => {
            clearTimeout(timer)
            signal?.removeEventListener('abort', drop)
            open.delete(id)
            resolve(r)
          },
        })
        send({
          jsonrpc: '2.0',
          id,
          method: 'elicitation/create',
          params: { message, requestedSchema: { type: 'object', properties: {} } },
        })
      })
    },

    settle(msg) {
      const w = open.get(String(msg.id))
      if (!w) return false
      // 回的是错误 = 客户端根本不会弹，和它 0 秒内自己回 cancel 是一回事
      const ms = msg.error ? 0 : Math.round(performance.now() - w.since)
      const how = msg.result?.action
      // 只有明确的 accept 才算同意，不认识的一律按没同意
      w.end({ how: how === 'accept' || how === 'decline' ? how : 'cancel', ms })
      return true
    },

    close() {
      closed = true
      for (const id of [...open.keys()]) dismiss(id, '这次调用已经结束', 'gone')
    },
  }
}
