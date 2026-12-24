/**
 * 一次调用还剩多少时间（ADR 0114）：Codex 等一个工具最多 120 秒，到点发的取消和用户按 Esc 一模一样，
 * 我们会当成用户不要了去停作业，所以必须赶在前面回。弹窗开着时它不计时，那段时间也不算
 */
export interface Budget {
  /** 还剩多少毫秒 */
  left: () => number
  /** 到点了（不是用户取消，也不是会话没了：只是这次不等了） */
  signal: AbortSignal
  /** 弹窗开出来时调，返回关掉时调的 */
  popup: () => () => void
  /** 这次调用已经有了回答：不再到点 */
  stop: () => void
}

export function budgetOf(totalMs: number): Budget {
  const ctl = new AbortController()
  let rest = totalMs
  let from = performance.now()
  let open = 0
  let stopped = false
  let timer: ReturnType<typeof setTimeout> | undefined
  const left = () => Math.max(0, open ? rest : rest - (performance.now() - from))
  const run = () => {
    from = performance.now()
    timer = setTimeout(() => ctl.abort(new Error('这次调用等得够久了')), Math.max(0, rest))
  }
  run()
  return {
    left,
    signal: ctl.signal,
    popup: () => {
      if (!open) {
        rest = left()
        clearTimeout(timer)
      }
      open++
      return () => {
        if (!--open && !stopped) run()
      }
    },
    stop: () => {
      stopped = true
      clearTimeout(timer)
    },
  }
}
