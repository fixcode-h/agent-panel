import { useLayoutEffect, useRef, type RefObject } from 'react'
import { motionMs, motionOn } from '@/lib/motion'

/** 滑块在容器里的位置和大小（相对容器的 offset 坐标） */
export interface SlideBox {
  x: number
  y: number
  w: number
  h: number
}

/** 默认：滑块和选中项一样大（分段切换的选中块） */
export const itemBox = (n: HTMLElement): SlideBox => ({
  x: n.offsetLeft,
  y: n.offsetTop,
  w: n.offsetWidth,
  h: n.offsetHeight,
})

/**
 * 选中项底下画的 ::after 指示条（页签的下划线）：按它算出的位置和大小，颜色、圆角也照它，
 * 这样各种页签样式（粗条、圆头细线）都不用另写一份
 */
export function afterBox(n: HTMLElement, slider: HTMLElement): SlideBox {
  const a = getComputedStyle(n, '::after')
  const px = (v: string) => (Number.isFinite(parseFloat(v)) ? parseFloat(v) : 0)
  const h = px(a.height)
  const left = px(a.left)
  const right = px(a.right)
  slider.style.background = a.backgroundColor
  slider.style.borderRadius = a.borderRadius
  return {
    x: n.offsetLeft + left,
    y: n.offsetTop + n.offsetHeight - px(a.bottom) - h,
    w: n.offsetWidth - left - right,
    h,
  }
}

/**
 * 选中项变了时，滑块从旧位置滑到新位置（页签条、分段切换共用，ADR 0097）。
 * 平时选中样式画在选中项自己身上（界面检查按它量对比度），只在滑动的那一段时间里给容器挂 data-sliding、
 * 由一块独立的滑块代画，结束后交还。设置里关了「页签滑块」或档位不够时直接跳。
 *
 * group：放滑块的容器（要是选中项的 offsetParent）；current：现在选中的那一项；每次渲染后比一次，不用传 key。
 */
export function useSlideIndicator({
  group,
  slider,
  current,
  box = (n) => itemBox(n),
}: {
  group: () => HTMLElement | null
  slider: RefObject<HTMLElement | null>
  current: () => HTMLElement | null
  box?: (n: HTMLElement, slider: HTMLElement) => SlideBox
}) {
  const prev = useRef<HTMLElement | null>(null)
  const timer = useRef(0)
  // 不写依赖：每次渲染后都要看选中项变没变（页签条不知道哪个 key 是选中的，只能看 DOM）
  useLayoutEffect(() => {
    const from = prev.current
    const to = current()
    prev.current = to
    const g = group()
    const el = slider.current
    if (!from || !to || from === to || !g || !el || !from.isConnected || !motionOn('tabs')) return
    const place = (b: SlideBox) => {
      el.style.width = `${b.w}px`
      el.style.height = `${b.h}px`
      el.style.transform = `translate(${b.x}px, ${b.y}px)`
    }
    el.style.transition = 'none'
    place(box(from, el))
    g.dataset.sliding = ''
    void el.offsetWidth
    el.style.transition = ''
    place(box(to, el))
    window.clearTimeout(timer.current)
    timer.current = window.setTimeout(() => delete g.dataset.sliding, motionMs(200))
  })
  useLayoutEffect(() => () => window.clearTimeout(timer.current), [])
}
