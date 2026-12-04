/**
 * 动效开关落到页面上（ADR 0097）：按设置算出关掉的动效，写成 html 的 data-motion-off（空格分隔的 id）、
 * data-motion（实际档位）和 --motion-speed。index.css 的「动效开关」一节按这几个属性停掉对应的动画，
 * 组件里要自己起动画的（页签滑块、列表退场、数字滚动）用 motionOn(id) 先问一声。
 */
import { MotionSettings, effectiveMotionLevel, motionOffIds } from '@shared/motion/settings'
import type { MotionId } from '@shared/motion/registry'

const REDUCE = '(prefers-reduced-motion: reduce)'
// 模块状态：会话，最近一次的动效设置；系统「减少动态效果」切换时按它重算
let current: MotionSettings = MotionSettings.parse(undefined)
// 模块状态：接线，第一次应用时挂上系统设置的监听，之后不再重复挂
let watching = false

const systemReduced = () => !!window.matchMedia?.(REDUCE).matches

function write() {
  const root = document.documentElement
  const reduced = systemReduced()
  root.dataset.motion = effectiveMotionLevel(current, reduced)
  root.dataset.motionOff = motionOffIds(current, reduced).join(' ')
  // 跟随系统关掉时，index.css 里按系统设置兜底的那几条也不生效
  if (current.followSystem) delete root.dataset.motionIgnoreSystem
  else root.dataset.motionIgnoreSystem = ''
  root.style.setProperty('--motion-speed', String(current.speed))
}

/** 设置变了（或刚取回来）时调用 */
export function applyMotion(s: MotionSettings | undefined) {
  current = MotionSettings.parse(s)
  write()
  if (!watching && window.matchMedia) {
    watching = true
    window.matchMedia(REDUCE).addEventListener?.('change', write)
  }
}

/** 这一类动效现在开着没有：组件自己用 JS 起动画前问一声，关着就直接跳到结果 */
export function motionOn(id: MotionId): boolean {
  const root = document.documentElement
  if (root.dataset.motion === 'off') return false
  const off = root.dataset.motionOff
  // 设置还没取回来时按默认算（标准档），和 CSS 一致
  if (off === undefined) return !motionOffIds(current, systemReduced()).includes(id)
  return !off.split(' ').includes(id)
}

/** 按当前速度缩放一个时长（毫秒）：JS 里计时（动画结束后收尾）要和 CSS 的 --dur-* 一致 */
export function motionMs(ms: number): number {
  const v = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--motion-speed'))
  return Math.round(ms * (Number.isFinite(v) && v > 0 ? v : 1))
}
