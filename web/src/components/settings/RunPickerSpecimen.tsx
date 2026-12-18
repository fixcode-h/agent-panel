import { useState } from 'react'
import { t } from '@shared/i18n'
import { RunPicker } from '@/components/ui/run-picker'
import { RoleLockChip } from '@/components/tasks/ProjectRoleChip'

// 示例数据：CLI 名、模型名、强度照真实的写，不翻译
const MODELS = ['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5']
const STEPS = ['low', 'medium', 'high', 'xhigh', 'max']

/**
 * 设置 → 组件里「输入框小下拉」那一格：对话中锁住的角色，后面是合一的 Agent / 模型 / 强度 / 快速按钮（RunPicker）。
 * 换模型后那一段带小点、右上角能回到角色的设置；闪电只有 Opus 能开（只在这一格里变，不改任何对话）
 */
export function RunPickerSpecimen() {
  const [model, setModel] = useState('')
  const [effort, setEffort] = useState('high')
  const [fast, setFast] = useState(false)
  const shown = model || MODELS[0]
  const canFast = shown === MODELS[0]
  return (
    <div className="flex flex-wrap items-center gap-1">
      <RoleLockChip name={t('协调器')} />
      <RunPicker
        aria={t('对话用的 Agent 和模型')}
        title={t('对话用的 Agent、模型和思考强度')}
        parts={[
          {
            key: 'cli',
            label: 'Claude Code',
            title: t('Agent'),
            dot: '#d97757',
            value: '',
            options: [{ value: '', label: t('{name}（角色）', { name: 'Claude Code' }), dot: '#d97757' }],
            onChange: () => {},
          },
          {
            key: 'model',
            label: shown,
            title: t('模型'),
            changed: model !== '',
            value: model,
            options: MODELS.map((m, i) => ({
              value: i === 0 ? '' : m,
              label: i === 0 ? t('{name}（角色）', { name: m }) : m,
            })),
            onChange: setModel,
          },
        ]}
        steps={STEPS.map((id) => ({ id, label: id }))}
        step={effort}
        onStep={setEffort}
        fast={{
          on: fast,
          available: canFast,
          reason: t('这个模型不支持快速模式'),
          onToggle: () => setFast(!fast),
        }}
        reset={
          model || fast
            ? {
                label: t('跟随角色「{name}」', { name: t('协调器') }),
                onReset: () => {
                  setModel('')
                  setFast(false)
                },
              }
            : undefined
        }
      />
    </div>
  )
}
