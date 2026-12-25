import type { ReactNode } from 'react'
import { t } from '@shared/i18n'
import { useUnsaved } from '@/lib/nav/unsaved'
import { Button } from './button'

/**
 * 列表底部吸住的「有未保存的修改」一条：撤销 + 保存。改动先停在草稿里、点保存才写的页面共用
 * （设置里的全局教训、侧栏「知识」整页的项目教训）
 */
export function UnsavedBar({
  text = t('有未保存的修改，确认后才会生效'),
  onReset,
  onSave,
  saveText = t('保存'),
  disabled,
  busy,
}: {
  text?: ReactNode
  onReset: () => void
  onSave: () => void
  saveText?: string
  /** 草稿有错（规则没写）时不让存 */
  disabled?: boolean
  busy?: boolean
}) {
  useUnsaved(true)
  return (
    <div
      data-unsaved-bar
      className="sticky bottom-0 z-10 flex items-center gap-2 rounded-xl bg-card px-4 py-2.5 shadow-pop"
    >
      <span className="flex-1 text-xs text-muted">{text}</span>
      <Button size="sm" variant="ghost" onClick={onReset} disabled={busy}>
        {t('撤销')}
      </Button>
      <Button size="sm" disabled={disabled || busy} onClick={onSave}>
        {saveText}
      </Button>
    </div>
  )
}
