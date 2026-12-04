import { Fragment, useState } from 'react'
import { Play } from 'lucide-react'
import type { Appearance } from '@shared/schema'
import { t } from '@shared/i18n'
import {
  MOTION_ITEMS,
  MOTION_LEVELS,
  MOTION_LEVEL_RANK,
  type MotionId,
  type MotionLevel,
} from '@shared/motion/registry'
import { MOTION_SPEED_MAX, MOTION_SPEED_MIN, MotionSettings } from '@shared/motion/settings'
import { applyLocalAppearance } from '@/lib/appearance'
import { Button } from '@/components/ui/button'
import { Segmented } from '@/components/ui/segmented'
import { Switch } from '@/components/ui/switch'
import { Group, Row } from '@/components/settings/parts'
import { Slider } from '@/components/settings/FontSection'
import { MotionPreview } from './MotionPreview'
import { motionDesc, motionLabel, motionLevelLabel } from './labels'

/**
 * 设置 →「外观 → 动效」（ADR 0097）：整体档位、速度、跟随系统、循环动画，下面按注册表逐项开关、点「预览」当场放一遍。
 * 改了立即生效（applyLocalAppearance），保存交给设置页的自动保存。
 */
export function MotionSection({ value, onChange }: { value: Appearance; onChange: (a: Appearance) => void }) {
  const m = MotionSettings.parse(value.motion)
  const set = (patch: Partial<MotionSettings>) => {
    const next = { ...value, motion: { ...m, ...patch } }
    onChange(next)
    applyLocalAppearance(next)
  }
  // 预览台：点哪一项的「预览」就放哪一项，n 每次加一让示例从头放
  const [preview, setPreview] = useState<{ id: MotionId; n: number } | null>(null)
  const rank = MOTION_LEVEL_RANK[m.level]
  return (
    <>
      <Group title={t('整体')}>
        <Row
          title={t('动效档位')}
          desc={t('精简只留弹出和展开；丰富再加数字滚动、子项依次浮现')}
          hint={t('关闭：所有动画瞬间完成，加载转圈照常转。下面逐项的开关在档位允许的范围里再关。')}
        >
          <div className="flex justify-end">
            <Segmented
              label={t('动效档位')}
              value={m.level}
              onChange={(level: MotionLevel) => set({ level })}
              options={MOTION_LEVELS.map((l) => ({ id: l, label: motionLevelLabel(l) }))}
            />
          </div>
        </Row>
        <Row title={t('速度')} desc={t('所有动效的时长一起缩放，数字越大越慢')}>
          <Slider
            label={t('动效速度')}
            value={m.speed}
            min={MOTION_SPEED_MIN}
            max={MOTION_SPEED_MAX}
            step={0.1}
            def={1}
            format={(v) => `${v.toFixed(1)}×`}
            onChange={(speed) => set({ speed })}
          />
        </Row>
        <Row title={t('跟随系统「减少动态效果」')} desc={t('系统打开时动画几乎全停，加载转圈照常转')}>
          <Switch
            aria-label={t('跟随系统「减少动态效果」')}
            checked={m.followSystem}
            onCheckedChange={(followSystem) => set({ followSystem })}
          />
        </Row>
      </Group>
      <Group title={t('逐项')}>
        {MOTION_ITEMS.map((item) => {
          const allowed = MOTION_LEVEL_RANK[item.level] <= rank
          const isLoop = 'loop' in item && item.loop
          const on = allowed && (isLoop ? m.loops : !m.off.includes(item.id))
          return (
            <Fragment key={item.id}>
              <Row
                title={motionLabel(item.id)}
                desc={
                  allowed
                    ? motionDesc(item.id)
                    : t('当前档位不包含这一项，调到「{level}」才会开', {
                        level: motionLevelLabel(item.level),
                      })
                }
              >
                <div className="flex items-center justify-end gap-3">
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => setPreview((p) => ({ id: item.id, n: (p?.n ?? 0) + 1 }))}
                  >
                    <Play className="h-3 w-3" />
                    {t('预览')}
                  </Button>
                  <Switch
                    aria-label={motionLabel(item.id)}
                    checked={on}
                    disabled={!allowed}
                    onCheckedChange={(v) =>
                      isLoop
                        ? set({ loops: v })
                        : set({ off: v ? m.off.filter((x) => x !== item.id) : [...m.off, item.id] })
                    }
                  />
                </div>
              </Row>
              {/* 预览台紧跟在点的那一行下面，不用滚回去看 */}
              {preview?.id === item.id && (
                <div data-surface className="flex min-h-32 items-center justify-center rounded-lg bg-card p-4">
                  <MotionPreview key={preview.n} id={item.id} />
                </div>
              )}
            </Fragment>
          )
        })}
      </Group>
    </>
  )
}
