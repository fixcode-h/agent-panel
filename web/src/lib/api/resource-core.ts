/**
 * useResource 的纯逻辑部分（不依赖 React，单测直接测）：一份「从接口取来、之后可能被推送换掉」的数据。
 * 只认最后一次：先发的请求后回来、或者回来之前推送已经给了更新的整份，都丢掉，不拿旧数据盖新数据
 */
export interface ResourceState<T> {
  /** 还没取到过是 undefined；重取期间留着上一份，界面不闪 */
  data: T | undefined
  /** 最近一次取失败的错误；取成功或被推送换掉后清空 */
  error: Error | null
  loading: boolean
}

export const IDLE: ResourceState<never> = { data: undefined, error: null, loading: false }

export function resourceCore<T>(onState: (s: ResourceState<T>) => void, onError?: (e: Error) => void) {
  let seq = 0
  let stopped = false
  let state: ResourceState<T> = IDLE
  const emit = (patch: Partial<ResourceState<T>>) => {
    state = { ...state, ...patch }
    onState(state)
  }
  return {
    state: () => state,
    /** 取一次；期间又取了一次或被 set 换掉，这一次的结果作废 */
    async run(load: () => Promise<T>) {
      if (stopped) return
      const mine = ++seq
      emit({ loading: true })
      try {
        const data = await load()
        if (mine === seq && !stopped) emit({ data, error: null, loading: false })
      } catch (e) {
        if (mine !== seq || stopped) return
        emit({ error: e as Error, loading: false })
        onError?.(e as Error)
      }
    },
    /** 直接换成这一份（推送来的整份、或操作接口返回的新值）：比还在路上的请求新，那次请求作废 */
    set(next: T | ((cur: T | undefined) => T)) {
      if (stopped) return
      seq++
      const data = typeof next === 'function' ? (next as (cur: T | undefined) => T)(state.data) : next
      emit({ data, error: null, loading: false })
    },
    /** 组件卸载或换了查询条件：之后回来的结果都不要 */
    stop() {
      stopped = true
    },
  }
}
