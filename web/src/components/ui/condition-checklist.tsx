import { Check, Circle } from 'lucide-react'
import { t } from '@shared/i18n'
import { cn } from '@/lib/utils'

export interface ConditionItem {
  ok: boolean
  label: string
  /** 现在实际是什么样，写在行尾 */
  actual?: string
}

/**
 * 逐条打勾的条件清单：等你操作的到达条件（UserActionArrival）、对话等待条（WaitBar）共用。
 * 成立的打绿勾，还没成立的空圈，行尾小字写现在的样子
 */
export function ConditionChecklist({ items, className }: { items: ConditionItem[]; className?: string }) {
  if (!items.length) return null
  return (
    <ul className={cn('flex flex-col gap-0.5 pl-0.5', className)} data-condition-checklist>
      {items.map((x, i) => (
        <li key={i} className="flex min-w-0 items-start gap-2 text-footnote">
          {x.ok ? (
            <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-success" aria-label={t('已成立')} />
          ) : (
            <Circle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-subtle" aria-label={t('还没成立')} />
          )}
          <span className="min-w-0 break-words">{x.label}</span>
          {x.actual && <span className="ml-auto shrink-0 text-caption text-subtle">{x.actual}</span>}
        </li>
      ))}
    </ul>
  )
}
