/**
 * 动效注册表：面板里每一类动效登记一项（ADR 0097）。
 * 设置 →「外观 → 动效」按它列逐项开关；web/src/lib/motion 按它和用户设置算出哪些关掉，写到 html 的 data-motion-off 上，
 * CSS（index.css 的「动效开关」一节）和 JS（motionOn）都只认这里的 id。新加一类动效：先在这里登记，再写它的样式和开关规则。
 */
export const MOTION_LEVELS = ['off', 'lite', 'standard', 'rich'] as const
export type MotionLevel = (typeof MOTION_LEVELS)[number]

/** 档位的先后：一项动效在档位不低于它的 level 时才开 */
export const MOTION_LEVEL_RANK: Record<MotionLevel, number> = { off: 0, lite: 1, standard: 2, rich: 3 }

export interface MotionItem {
  id: string
  /** 从哪一档起开：lite 是精简档也保留的（弹出、展开），rich 是只有丰富档才开的（逐项浮现、数字滚动） */
  level: Exclude<MotionLevel, 'off'>
  /** 一直循环的动画（流光、等待点、呼吸）：设置里「等待中的循环动画」统一管 */
  loop?: boolean
}

export const MOTION_ITEMS = [
  { id: 'popup', level: 'lite' },
  { id: 'collapse', level: 'lite' },
  { id: 'tabs', level: 'standard' },
  { id: 'page', level: 'standard' },
  { id: 'list', level: 'standard' },
  { id: 'skeleton', level: 'standard' },
  { id: 'state', level: 'standard' },
  { id: 'press', level: 'standard' },
  { id: 'stagger', level: 'rich' },
  { id: 'number', level: 'rich' },
  { id: 'loops', level: 'standard', loop: true },
] as const satisfies readonly MotionItem[]

export type MotionId = (typeof MOTION_ITEMS)[number]['id']
export const MOTION_IDS = MOTION_ITEMS.map((m) => m.id) as MotionId[]
