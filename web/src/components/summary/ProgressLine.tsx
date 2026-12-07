import { cn } from '@/lib/utils'

/** 2026-12-02 → 12/2：同一张卡里不会跨年，短一点好扫 */
const shortDay = (day: string) => {
  const m = /^\d{4}-(\d{2})-(\d{2})$/.exec(day)
  return m ? `${Number(m[1])}/${Number(m[2])}` : day
}

/**
 * 按天的短时间线：每天一行「日期 + 一句」，左边一根竖线串起来（ADR 0101）。
 * 写成通用的形状（只要 day + text），周报条目的进展先用；以后诊断报告、测试历史这类按天的记录也能直接用
 */
export function ProgressLine({ items, className }: { items: { day: string; text: string }[]; className?: string }) {
  if (!items.length) return null
  return (
    <ol className={cn('relative flex flex-col gap-1 pl-4', className)} data-progress-line>
      <span aria-hidden className="absolute top-1.5 bottom-1.5 left-[3px] w-px bg-line-strong" />
      {items.map((p, i) => (
        <li key={i} className="relative flex min-w-0 gap-2 leading-relaxed">
          <span
            aria-hidden
            className={cn(
              'absolute top-[0.55em] -left-4 h-[7px] w-[7px] rounded-full border border-card',
              i === items.length - 1 ? 'bg-accent' : 'bg-line-strong',
            )}
          />
          {p.day && <span className="shrink-0 text-subtle tabular-nums">{shortDay(p.day)}</span>}
          <span className="min-w-0 text-muted">{p.text}</span>
        </li>
      ))}
    </ol>
  )
}
