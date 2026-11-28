import { FileText, Puzzle, ShieldAlert } from 'lucide-react'
import type { LessonPromotion } from '@shared/schema'
import { t } from '@shared/i18n'
import { cn } from '@/lib/utils'

/** 去处的图标和说法：技能、AGENTS.md、钩子各一种 */
const KIND: Record<LessonPromotion['kind'], { icon: typeof Puzzle; label: (ref: string) => string }> = {
  skill: { icon: Puzzle, label: (ref) => (ref ? t('已沉淀 → 技能 {name}', { name: ref }) : t('已沉淀 → 技能')) },
  agents: { icon: FileText, label: () => t('已沉淀 → AGENTS.md') },
  hook: { icon: ShieldAlert, label: () => t('已沉淀 → 钩子') },
}

/**
 * 沉淀去处小标（知识页「去处」、教训列表共用）：这条教训打包进了哪个技能、写进了项目 AGENTS.md 还是转成了钩子；
 * 沉淀后又犯了的在后面标红「又犯 N 次」，提醒去恢复单条推送。设置 → 组件微调「沉淀去处小标」能关掉（--c-destBadge-*）
 */
export function DestinationBadge({
  to,
  regressed = 0,
  className,
}: {
  to: Pick<LessonPromotion, 'kind' | 'ref'>
  regressed?: number
  className?: string
}) {
  const k = KIND[to.kind]
  const Icon = k.icon
  return (
    <span
      data-dest-badge=""
      className={cn(
        'chip-lift min-w-0 shrink items-center gap-1 rounded-sm bg-sel px-1.5 text-caption leading-5 text-subtle [display:var(--c-destBadge-show)]',
        className,
      )}
    >
      <Icon className="h-3 w-3 shrink-0" />
      <span className="min-w-0 truncate">{k.label(to.ref)}</span>
      {regressed > 0 && (
        <span className="shrink-0 text-danger [display:var(--c-destBadge-regressed)]">
          · {t('又犯 {n} 次', { n: regressed })}
        </span>
      )}
    </span>
  )
}
