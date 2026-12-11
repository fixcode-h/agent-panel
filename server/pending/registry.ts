/**
 * 没出结果的异步项登记表（ADR 0103 第 3.3 节）：每种来源（后台命令、等别的对话……）登记一个「这个对话名下还有哪些没出结果」，
 * wait_results 按它列出要等的项；结果出来时来源自己调 ./waits.ts 的 claim 把结果交给在等的工具。
 * 新加的异步能力只在这里登记一种来源，不再各写一套等法
 */
import type { PendingItem } from '../../shared/host/pending.ts'

export interface PendingKind {
  /** 来源的名字（background、conv……）：只用来去重和排查 */
  kind: string
  /** 这个对话名下还没出结果的项；id 要和交结果时 claim 用的一致 */
  open(taskId: string): PendingItem[] | Promise<PendingItem[]>
}

export function createPendingRegistry() {
  const kinds = new Map<string, PendingKind>()
  return {
    register(k: PendingKind) {
      kinds.set(k.kind, k)
    },
    /** 这个对话名下所有来源还没出结果的项；某个来源读失败不拖累别的 */
    async open(taskId: string): Promise<PendingItem[]> {
      const all = await Promise.all(
        [...kinds.values()].map(async (k) => await Promise.resolve(k.open(taskId)).catch(() => [])),
      )
      return all.flat()
    },
  }
}

export type PendingRegistry = ReturnType<typeof createPendingRegistry>
