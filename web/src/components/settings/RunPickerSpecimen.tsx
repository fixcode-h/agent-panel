import { useState } from 'react'
import { t } from '@shared/i18n'
import { ChipSelect } from '@/components/ui/chip-select'
import { RoleLockChip } from '@/components/tasks/ProjectRoleChip'

// 示例数据：模型名照真实的写，不翻译
const MODELS = ['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5']

/**
 * 设置 → 组件里「输入框小下拉」那一格：对话中锁住的角色，后面的模型下拉改过时带小点、列表顶上有「跟随角色」。
 * 点下拉里的项能看到小点出现、消失（只在这一格里变，不改任何对话）
 */
export function RunPickerSpecimen() {
  const [model, setModel] = useState('claude-sonnet-5-5')
  const options = MODELS.map((m, i) => ({
    value: i === 0 ? '' : m,
    label: i === 0 ? t('{name}（角色）', { name: m }) : m,
  }))
  return (
    <div className="flex flex-wrap items-center gap-1">
      <RoleLockChip name={t('协调器')} />
      <ChipSelect
        title={t('模型')}
        value={model}
        options={options}
        onChange={setModel}
        changed={model !== ''}
        reset={model ? { label: t('跟随角色「{name}」', { name: t('协调器') }), hint: MODELS[0] } : undefined}
      />
    </div>
  )
}
