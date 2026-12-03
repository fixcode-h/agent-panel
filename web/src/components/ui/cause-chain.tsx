import { Fragment, useSyncExternalStore, type ReactNode } from 'react'
import { ArrowRight } from 'lucide-react'
import { compValue } from '@shared/component-style'
import { cn } from '@/lib/utils'
import { componentsSnapshot, subscribeComponents } from '@/lib/appearance'

/** 一步：label 短名（触发、数据缺口、出错点）、text 一句话、sub 下面一行小字（资源名、文件名） */
export interface CauseChainStep {
  label: string
  text: string
  sub?: string
  tone: 'neutral' | 'warning' | 'danger' | 'accent'
}

/** 编号圆点的颜色：出错点读设置里的颜色（--c-causeChain-fault），实心最醒目；别的用浅底 */
const DOT: Record<CauseChainStep['tone'], string> = {
  neutral: 'bg-sel text-muted',
  warning: 'bg-warning/15 text-warning',
  danger: 'bg-(--c-causeChain-fault) text-on-danger',
  accent: 'bg-accent-soft text-accent-text',
}

/**
 * 因果链（用户 2026-12-03 定）：把「A 导致 B 导致 C」拆成编号的几步，一眼看出怎么一步步出错的。
 * 诊断报告根因卡片在用，别处要讲因果的也用它。竖排一步一行、编号连成竖线；横排用箭头连起来（设置 → 组件 →「因果链」）。
 * render 把 text / sub 画成富文本（诊断报告里是行内 Markdown，带代码标记）；不给就按纯文字
 */
export function CauseChain({
  steps,
  render = (s) => s,
  className,
}: {
  steps: CauseChainStep[]
  render?: (s: string) => ReactNode
  className?: string
}) {
  const style = useSyncExternalStore(subscribeComponents, componentsSnapshot)
  if (!steps.length) return null
  const row = compValue(style, 'causeChain', 'dir') === 'row'
  const dot = (s: CauseChainStep, i: number) => (
    <span
      aria-hidden
      className={cn(
        'mt-px inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-caption font-semibold tabular-nums',
        DOT[s.tone],
      )}
    >
      {i + 1}
    </span>
  )
  const label = (s: CauseChainStep) => (
    <span className={cn('shrink-0 text-footnote', s.tone === 'danger' ? 'font-medium text-danger' : 'text-subtle')}>
      {s.label}
    </span>
  )
  const sub = (s: CauseChainStep) =>
    s.sub ? (
      <div className="mt-0.5 text-footnote text-subtle [display:var(--c-causeChain-sub)]">{render(s.sub)}</div>
    ) : null
  if (row)
    return (
      <ol
        data-cause-chain="row"
        className={cn('m-0 flex list-none flex-wrap items-start gap-x-1.5 gap-y-2 p-0', className)}
      >
        {steps.map((s, i) => (
          <Fragment key={i}>
            {i > 0 && <ArrowRight aria-hidden className="mt-1 h-3.5 w-3.5 shrink-0 text-subtle" />}
            <li className="flex max-w-xs min-w-0 gap-1.5">
              {dot(s, i)}
              <div className="min-w-0">
                {label(s)}
                <div className={cn('text-body text-fg', s.tone === 'danger' && 'font-medium')}>{render(s.text)}</div>
                {sub(s)}
              </div>
            </li>
          </Fragment>
        ))}
      </ol>
    )
  return (
    <ol data-cause-chain="column" className={cn('m-0 list-none p-0', className)}>
      {steps.map((s, i) => (
        <li key={i} className="relative flex gap-2.5 pb-2.5 last:pb-0">
          {/* 编号之间的竖线：最后一步不画 */}
          {i < steps.length - 1 && (
            <span aria-hidden className="absolute top-6 bottom-0 left-2.5 w-px -translate-x-1/2 bg-line-strong" />
          )}
          {dot(s, i)}
          <div className="min-w-0 flex-1">
            <div className="flex min-w-0 items-baseline gap-2">
              <span className="w-[4.5em] shrink-0">{label(s)}</span>
              <div className={cn('min-w-0 text-body text-fg', s.tone === 'danger' && 'font-medium')}>
                {render(s.text)}
              </div>
            </div>
            {s.sub && <div className="pl-[calc(4.5em+0.5rem)]">{sub(s)}</div>}
          </div>
        </li>
      ))}
    </ol>
  )
}
