import { useEffect, useRef, useState } from 'react'

/**
 * 状态换了时给元素一次 state-swap（新状态淡入、外圈亮一下再褪，ADR 0097）。返回要加的 class 和 key：
 * key 换了动画才会重放。第一次渲染不放。设置里关了「状态变化」时 CSS 直接停掉。
 */
export function useStateSwap(state: string | undefined): { swapClass: string; swapKey: number } {
  const last = useRef(state)
  const [n, setN] = useState(0)
  useEffect(() => {
    if (last.current === state) return
    last.current = state
    setN((x) => x + 1)
  }, [state])
  return { swapClass: n ? 'state-swap' : '', swapKey: n }
}
