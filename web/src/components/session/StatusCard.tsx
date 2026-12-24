import {
  BellRing,
  GitMerge,
  Hourglass,
  Info,
  ListChecks,
  MessageCircleQuestion,
  MessageSquare,
  SquareTerminal,
  Users,
  Workflow,
  type LucideIcon,
} from 'lucide-react'
import { t } from '@shared/i18n'
import type { Task } from '@shared/schema'
import type { ChildEntry } from '@shared/task'
import type { DiagItem, DiagTone } from '@shared/tasks/diagnosis'
import { cn } from '@/lib/utils'
import { SessionCard, SessionRow } from './SessionCard'
import { StateIcon, useDiagnosis } from './state-icon'

const KIND_ICON: Record<DiagItem['kind'], LucideIcon> = {
  child: MessageSquare,
  helper: Users,
  job: SquareTerminal,
  workflow: Workflow,
  ask: MessageCircleQuestion,
  api: Hourglass,
  plan: ListChecks,
  nudge: BellRing,
  branch: GitMerge,
  hint: Info,
}

const TONE: Record<DiagTone, string> = {
  accent: 'text-accent-text',
  warning: 'text-warning',
  danger: 'text-danger',
  subtle: 'text-muted',
  success: 'text-success',
}

/**
 * 会话栏最上面的「状态」：这个对话现在是什么情况、在等什么、为什么停住了（见 shared/tasks/diagnosis.ts）。
 * 那句话照旧把子对话算进去（「在等 2 个子对话」），但子对话不在这里逐个列：
 * 它们只有一个家，输入框上方的子对话面板（ADR 0034），右栏再列一遍就是两处
 */
export function StatusCard({ task, kids }: { task: Task; kids?: (ChildEntry & { title: string })[] }) {
  const d = useDiagnosis(task, kids)
  const items = d.items.filter((x) => x.kind !== 'child')
  return (
    <SessionCard id="status" title={t('状态')}>
      <div className="flex items-start gap-2.5 px-0 py-1" data-diagnosis={d.state}>
        {/* 图标说的就是旁边这句话，读屏不念两遍 */}
        <span aria-hidden className="mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center">
          <StateIcon d={d} task={task} />
        </span>
        <p className="line-clamp-2 min-w-0 flex-1 text-body leading-5 text-fg" title={d.headline}>
          {d.headline}
        </p>
      </div>
      {items.length > 0 && (
        <div className="mt-1 flex flex-col">
          {items.map((x, i) => {
            const Icon = KIND_ICON[x.kind]
            return (
              <SessionRow
                key={`${x.kind}-${x.taskId ?? i}`}
                icon={<Icon className={x.kind === 'hint' ? 'text-subtle' : undefined} />}
                title={[x.text, x.detail].filter(Boolean).join('\n')}
                wrap={x.kind === 'hint'}
                className={cn('min-h-0 py-1', x.kind === 'hint' && 'text-muted')}
              >
                <span>{x.text}</span>
                {x.detail && (
                  <span
                    className={cn('text-xs', x.tone === 'danger' || x.tone === 'warning' ? TONE[x.tone] : 'text-muted')}
                  >
                    {' · '}
                    {x.detail}
                  </span>
                )}
              </SessionRow>
            )
          })}
        </div>
      )}
    </SessionCard>
  )
}
