import type { ReactNode } from 'react'
import { AppWindow, Check, SquareTerminal, X, type LucideIcon } from 'lucide-react'
import { t } from '@shared/i18n'
import type { AppProxyEvent, ProxyCheck } from '@shared/tools/app-proxy/schema'
import { cn } from '@/lib/utils'
import type { StatusTone } from '@/components/ui/status-pill'
import { clock, ms } from './view'

const DOT: Record<StatusTone, string> = {
  run: 'bg-run',
  ok: 'bg-success',
  wait: 'bg-warning',
  err: 'bg-danger',
  idle: 'bg-line-strong',
}

export function Dot({ tone, className }: { tone: StatusTone; className?: string }) {
  return <span className={cn('h-1.5 w-1.5 shrink-0 rounded-full', DOT[tone], className)} />
}

/** 程序的图标：有自己的就画它自己的，Agent 和取不到的用线框图标 */
export function AppIcon({ icon, agent, className }: { icon?: string; agent?: boolean; className?: string }) {
  if (icon) return <img src={icon} alt="" className={cn('h-5 w-5 shrink-0 object-contain', className)} />
  const Icon = agent ? SquareTerminal : AppWindow
  return <Icon className={cn('h-4 w-4 shrink-0 text-muted', className)} />
}

/** 左栏一行：程序或代理。右边的开关不在按钮里，点它不会切换正在看的那一项 */
export function SideRow({
  icon,
  title,
  tone,
  sub,
  right,
  on,
  onClick,
  ...data
}: {
  icon: ReactNode
  title: string
  tone: StatusTone
  sub: ReactNode
  right?: ReactNode
  on?: boolean
  onClick: () => void
  [k: `data-${string}`]: string | undefined
}) {
  return (
    <div
      {...data}
      className={cn('flex w-full items-center gap-2.5 rounded-lg pr-2.5', on ? 'bg-active' : 'hover:bg-hover')}
    >
      <button
        type="button"
        onClick={onClick}
        aria-current={on || undefined}
        className="flex min-w-0 flex-1 cursor-pointer items-center gap-2.5 py-2 pl-2.5 text-left"
      >
        <span
          className={cn(
            'grid h-8 w-8 shrink-0 place-items-center rounded-lg',
            tone === 'err' ? 'bg-danger/12 text-danger' : on ? 'bg-accent-soft text-accent-text' : 'bg-sel text-muted',
          )}
        >
          {icon}
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-body font-medium text-fg">{title}</span>
          <span className="mt-0.5 flex min-w-0 items-center gap-1.5 text-caption text-muted">
            <Dot tone={tone} />
            <span className={cn('truncate', tone === 'err' && 'text-danger')}>{sub}</span>
          </span>
        </span>
      </button>
      {right}
    </div>
  )
}

export function SideTitle({ children, count, action }: { children: ReactNode; count?: number; action?: ReactNode }) {
  return (
    <div className="flex h-8 items-center gap-1.5 px-2.5">
      <h3 className="text-footnote font-semibold text-muted">{children}</h3>
      {count !== undefined && <span className="font-mono text-caption text-subtle">{count}</span>}
      <span className="flex-1" />
      {action}
    </div>
  )
}

/** 右栏一行设置：左边说清楚，右边是控件 */
export function Rule({ title, note, children }: { title: string; note?: ReactNode; children?: ReactNode }) {
  return (
    <div className="flex items-start gap-3">
      <div className="min-w-0 flex-1">
        <p className="text-body">{title}</p>
        {note && <p className="mt-0.5 text-footnote leading-relaxed text-subtle">{note}</p>}
      </div>
      <div className="flex min-h-5 shrink-0 items-center">{children}</div>
    </div>
  )
}

/** 整宽的一条提醒：现在怎么了、为什么、能做什么 */
export function Notice({
  tone,
  icon: Icon,
  title,
  actions,
  children,
  ...data
}: {
  tone: 'err' | 'wait' | 'idle'
  icon: LucideIcon
  title: ReactNode
  actions?: ReactNode
  children?: ReactNode
  [k: `data-${string}`]: string | undefined
}) {
  return (
    <div
      {...data}
      role="status"
      className={cn(
        'flex shrink-0 flex-wrap items-center gap-x-3 gap-y-2 border-b px-4 py-3 md:px-5',
        { err: 'bg-danger/8', wait: 'bg-warning/8', idle: 'bg-sel/60' }[tone],
      )}
    >
      <Icon
        className={cn(
          'mt-0.5 h-[18px] w-[18px] shrink-0 self-start',
          { err: 'text-danger', wait: 'text-warning', idle: 'text-muted' }[tone],
        )}
      />
      <div className="min-w-0 flex-1 basis-72">
        <p className="text-body font-semibold">{title}</p>
        {children && <p className="mt-0.5 text-footnote leading-relaxed text-muted">{children}</p>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  )
}

/** 最近一小时的检测：一次一格，红的是没通。断线时十秒一次、平时一分钟一次，按分钟合起来画 */
export function CheckStrip({ checks, now }: { checks: ProxyCheck[]; now: number }) {
  const cells = Array.from({ length: 60 }, (_, i) => {
    const from = now - (60 - i) * 60_000
    const mine = checks.filter((c) => c.at > from && c.at <= from + 60_000)
    if (!mine.length) return { at: from, state: 'none' as const, ms: null }
    const bad = mine.some((c) => c.ms === null)
    return { at: mine[0]!.at, state: bad ? ('bad' as const) : ('ok' as const), ms: mine.at(-1)!.ms }
  })
  const top = Math.max(300, ...cells.map((c) => c.ms ?? 0))
  const bad = cells.filter((c) => c.state === 'bad').length
  return (
    <div data-check-strip="">
      <div
        className="flex h-8 items-end gap-[3px]"
        role="img"
        aria-label={bad ? t('最近一小时有 {n} 分钟没通', { n: bad }) : t('最近一小时都通')}
      >
        {cells.map((c, i) => (
          <span
            key={i}
            title={c.state === 'none' ? undefined : `${clock(c.at)} ${c.state === 'bad' ? t('没通') : ms(c.ms)}`}
            className={cn(
              'min-w-0 flex-1 rounded-[2px]',
              c.state === 'bad' ? 'h-full bg-danger' : c.state === 'ok' ? 'bg-success/55' : 'h-[12%] bg-sel',
            )}
            style={c.state === 'ok' ? { height: `${Math.round(20 + ((c.ms ?? 0) / top) * 70)}%` } : undefined}
          />
        ))}
      </div>
      <div className="mt-1.5 flex justify-between gap-2 text-caption text-subtle">
        <span>{t('1 小时前')}</span>
        <span className="truncate">{t('格子越高越慢，红色是没通')}</span>
        <span>{t('现在')}</span>
      </div>
    </div>
  )
}

/** 检测的一步：通了打勾，没通打叉，后面写结果 */
export function StepLine({
  state,
  children,
  note,
}: {
  state: 'ok' | 'err' | 'wait'
  children: ReactNode
  note?: ReactNode
}) {
  return (
    <li className="flex items-start gap-2.5" data-probe-step={state}>
      <span
        className={cn(
          'mt-0.5 grid h-4 w-4 shrink-0 place-items-center rounded-full',
          {
            ok: 'bg-success/15 text-success',
            err: 'bg-danger/15 text-danger',
            wait: 'bg-sel text-subtle',
          }[state],
        )}
      >
        {state === 'ok' && <Check className="h-2.5 w-2.5" strokeWidth={3} />}
        {state === 'err' && <X className="h-2.5 w-2.5" strokeWidth={3} />}
      </span>
      <span className="min-w-0 flex-1 text-body">{children}</span>
      {note && (
        <span className={cn('text-footnote', state === 'err' ? 'text-danger' : 'font-mono text-muted')}>{note}</span>
      )}
    </li>
  )
}

/** 最近发生的事，只列和这一项有关的 */
export function EventList({ events, of }: { events: AppProxyEvent[]; of: string }) {
  const mine = events.filter((e) => e.of.includes(of)).slice(0, 50)
  if (!mine.length) return <p className="text-footnote text-subtle">{t('还没有记录')}</p>
  return (
    <ol className="flex flex-col gap-3 text-footnote" data-app-proxy-events="">
      {mine.map((e, i) => (
        <li key={`${e.at}-${i}`} className="flex items-start gap-2.5">
          <Dot tone={e.tone} className="mt-1.5" />
          <span className="min-w-0 flex-1 leading-relaxed">{e.text}</span>
          <time className="shrink-0 font-mono text-caption leading-5 text-subtle">{clock(e.at)}</time>
        </li>
      ))}
    </ol>
  )
}
