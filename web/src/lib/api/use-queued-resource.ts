/**
 * 点一下就要马上变、同时存到服务端的整份状态（挂载的勾选、「外面能做什么」）：先显示算好的样子，
 * 改动排队发（服务端按点的顺序收到），最后一个回来才换上服务端返回的那一份——中间的换上去会让界面跳回去再跳过来。
 * 失败就提示并退回服务端现在的样子。别处改了照样跟着重取（useResource 的 changed）
 */
import { useCallback, useRef } from 'react'
import { toast } from '@/lib/toast'
import { useResource, type ResourceOpts } from './use-resource'

export function useQueuedResource<T>(load: () => Promise<T>, opts: ResourceOpts<T> = {}) {
  const latest = useRef<T>(undefined)
  const inflight = useRef(0)
  const queue = useRef<Promise<unknown>>(Promise.resolve())
  const res = useResource<T>(
    // 有改动还在路上时不取：取回来的可能还没算上那次改动。改动回来时带着整份新状态
    () => (inflight.current && latest.current ? Promise.resolve(latest.current) : load()),
    opts,
  )
  latest.current = res.data
  const { set, reload } = res

  /** 发一个改动，fn 返回改完的整份状态：成了原样给出来，失败已经提示过、给空 */
  const send = useCallback(
    (fn: () => Promise<T>): Promise<T | undefined> => {
      inflight.current++
      const run = queue.current.then(fn)
      queue.current = run.catch(() => undefined)
      return run.then(
        (s) => {
          if (!--inflight.current) set(s)
          return s
        },
        (e: Error) => {
          toast.error(e.message)
          if (!--inflight.current) void reload()
          return undefined
        },
      )
    },
    [set, reload],
  )

  /** 先显示算好的样子（渲染前连点两下也接着上一次的结果算） */
  const show = (next: T) => {
    latest.current = next
    set(next)
  }

  return { data: res.data, error: res.error, latest, show, send }
}
