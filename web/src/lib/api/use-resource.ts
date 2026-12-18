/**
 * 页面取数据的统一写法（重构设计 2026-12-18 第六期）：取一次、记着加载和出错、条件变了重取，
 * 并且能跟着服务端的推送更新，不自己开定时器轮询。以前每个组件各写一遍
 * 「useEffect 里 api.x().then(setX).catch(toast)」，过期的响应盖掉新数据、卸载后还 setState、
 * 断线重连后不补取这些细节各处不一样。
 *
 * - `changed`：服务端发「这一类数据变了」的通知时重取（shared/live/changed.ts 登记了有哪几类）；
 * - `push`：服务端把整份数据推过来时直接换上（后台作业、文件索引状态这类小而变得勤的）；
 * 两种都会在事件流断线重连后补取一次。
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import type { ChangedResource } from '@shared/live/changed'
import { onResourceChanged } from '@/lib/live/changed'
import { subscribePage } from '@/lib/live/page-stream'
import { IDLE, resourceCore, type ResourceState } from './resource-core'

export interface ResourceOpts<T> {
  /** 查询条件：变了就丢掉旧数据重取（和 useEffect 的依赖一个意思） */
  deps?: readonly unknown[]
  /** 条件还没齐时传 false：不取，data 是 undefined */
  enabled?: boolean
  /** 跟着「这一类数据变了」的通知重取；key 给了就只认带这个 key 的（例如父对话 id） */
  changed?: ChangedResource | { what: ChangedResource; key?: string }
  /**
   * 跟着页面事件流上的一种事件直接换数据：take 从推来的内容里取出新的整份，
   * 返回 undefined 表示这条和我无关（别的项目的状态）
   */
  push?: { event: string; take: (payload: never, cur: T | undefined) => T | undefined }
  /** 取失败时调（一般是 toast）；不给就只记在 error 里 */
  onError?: (e: Error) => void
}

export interface Resource<T> extends ResourceState<T> {
  /** 马上重取一次（做完一个操作之后） */
  reload: () => Promise<void>
  /** 直接换成这一份（操作接口已经返回了新值，不用再取） */
  set: (next: T | ((cur: T | undefined) => T)) => void
}

export function useResource<T>(load: () => Promise<T>, opts: ResourceOpts<T> = {}): Resource<T> {
  const [state, setState] = useState<ResourceState<T>>(IDLE)
  const core = useRef<ReturnType<typeof resourceCore<T>> | null>(null)
  // 取数函数和回调每次渲染都是新的：放进 ref，不让它们触发重取
  const loadRef = useRef(load)
  loadRef.current = load
  const optRef = useRef(opts)
  optRef.current = opts

  const enabled = opts.enabled ?? true
  const what = typeof opts.changed === 'string' ? opts.changed : opts.changed?.what
  const key = typeof opts.changed === 'string' ? undefined : opts.changed?.key
  const event = opts.push?.event

  useEffect(() => {
    // 换了查询条件：上一份是别的条件下的数据，不能接着显示
    setState(IDLE)
    if (!enabled) return
    const c = resourceCore<T>(setState, (e) => optRef.current.onError?.(e))
    core.current = c
    const again = () => void c.run(() => loadRef.current())
    again()
    const offs: (() => void)[] = []
    if (what) offs.push(onResourceChanged(what, key, again))
    if (event)
      offs.push(
        subscribePage<never>(
          event,
          (payload) => {
            const next = optRef.current.push?.take(payload, c.state().data)
            if (next !== undefined) c.set(next)
          },
          again,
        ),
      )
    return () => {
      c.stop()
      for (const off of offs) off()
      if (core.current === c) core.current = null
    }
    // 依赖由调用方的 deps 给：load / 回调走 ref，不进依赖
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, what, key, event, ...(opts.deps ?? [])])

  const reload = useCallback(() => core.current?.run(() => loadRef.current()) ?? Promise.resolve(), [])
  const set = useCallback<Resource<T>['set']>((next) => core.current?.set(next), [])
  return { ...state, reload, set }
}
