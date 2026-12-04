import { z } from 'zod'
import {
  MOTION_IDS,
  MOTION_ITEMS,
  MOTION_LEVEL_RANK,
  MOTION_LEVELS,
  type MotionId,
  type MotionLevel,
} from './registry.ts'

export const MOTION_SPEED_MIN = 0.5
export const MOTION_SPEED_MAX = 1.5

/** 设置 →「外观 → 动效」存的值（在 Appearance.motion 里） */
export const MotionSettings = z
  .object({
    /** 档位：关闭 / 精简 / 标准（默认）/ 丰富 */
    level: z.enum(MOTION_LEVELS).catch('standard').default('standard'),
    /** 所有时长一起缩放的倍数：大于 1 变慢，小于 1 变快 */
    speed: z.number().min(MOTION_SPEED_MIN).max(MOTION_SPEED_MAX).catch(1).default(1),
    /** 系统打开「减少动态效果」时按精简档处理 */
    followSystem: z.boolean().catch(true).default(true),
    /** 等待中的循环动画（流光、等待点、呼吸） */
    loops: z.boolean().catch(true).default(true),
    /** 逐项关掉的动效 id；不认识的 id 读的时候丢掉 */
    off: z
      .array(z.string())
      .catch([])
      .default([])
      .transform((ids) => ids.filter((id): id is MotionId => (MOTION_IDS as string[]).includes(id))),
  })
  .catch({ level: 'standard', speed: 1, followSystem: true, loops: true, off: [] })
  .default({ level: 'standard', speed: 1, followSystem: true, loops: true, off: [] })
export type MotionSettings = z.infer<typeof MotionSettings>

/**
 * 按设置算出这一刻关掉的动效：档位不够的、逐项关掉的、循环动画开关关掉的。
 * reduced 是系统的「减少动态效果」：跟随系统时把档位压到精简
 */
export function motionOffIds(s: MotionSettings, reduced = false): MotionId[] {
  let level: MotionLevel = s.level
  if (reduced && s.followSystem && MOTION_LEVEL_RANK[level] > MOTION_LEVEL_RANK.lite) level = 'lite'
  const rank = MOTION_LEVEL_RANK[level]
  return MOTION_ITEMS.filter(
    (m) => MOTION_LEVEL_RANK[m.level] > rank || s.off.includes(m.id) || ('loop' in m && m.loop && !s.loops),
  ).map((m) => m.id)
}

/** 实际生效的档位（跟随系统后的） */
export function effectiveMotionLevel(s: MotionSettings, reduced = false): MotionLevel {
  if (reduced && s.followSystem && MOTION_LEVEL_RANK[s.level] > MOTION_LEVEL_RANK.lite) return 'lite'
  return s.level
}
