import type { MouseEvent, ReactNode } from 'react'
import { ChevronRight, Plus, X, type LucideIcon } from 'lucide-react'
import { cn } from '@/lib/utils'
import type { StatusTone } from './status-pill'

const TILE: Record<StatusTone, string> = {
  run: 'bg-run-soft text-run',
  ok: 'bg-success/12 text-success',
  wait: 'bg-warning/12 text-warning',
  err: 'bg-danger/12 text-danger',
  idle: 'bg-sel text-muted',
}

/**
 * 一条链路：几个端点排成一行，端点之间的线表示这一段通没通（远程桌面：别的电脑 → 云服务器 → 这台电脑 → 3389）。
 * 哪一段断了一眼看得到，每个端点自己的操作就放在端点里。children 是 ChainNode 和 ChainLink 交替。
 * 按容器宽度排：宽（≥ 1152px）一行带连线，窄了两列、再窄一列，连线收起来，靠各端点的状态看。
 * tight：端点里没有按钮、只有两三行字时用（旁边还有一栏列表，放不到 1152px），≥ 768px 就排成一行，手机上也是两列
 */
export function LinkChain({
  className,
  tight,
  children,
}: {
  className?: string
  tight?: boolean
  children: ReactNode
}) {
  return (
    <div className={cn('@container min-w-0', className)}>
      <div
        data-tight={tight || undefined}
        className={cn(
          'group/chain grid gap-2',
          tight ? 'grid-cols-2 @3xl:flex @3xl:gap-0' : '@2xl:grid-cols-2 @6xl:flex @6xl:gap-0',
        )}
      >
        {children}
      </div>
    </div>
  )
}

/** 链路上的一个端点：图标、名字、状态，下面是要紧的一行（地址）、说明和操作 */
export function ChainNode({
  icon: Icon,
  tone,
  title,
  pill,
  tools,
  main,
  actions,
  className,
  onContextMenu,
  children,
  ...data
}: {
  icon: LucideIcon
  /** 图标块的颜色，和状态胶囊同一套 */
  tone: StatusTone
  title: string
  pill?: ReactNode
  /** 标题行右端的图标按钮 */
  tools?: ReactNode
  /** 要紧的一行：地址这类要抄、要认的 */
  main?: ReactNode
  /** 底部的按钮 */
  actions?: ReactNode
  className?: string
  onContextMenu?: (e: MouseEvent) => void
  /** 说明 */
  children?: ReactNode
  [k: `data-${string}`]: string | undefined
}) {
  return (
    <section
      {...data}
      onContextMenu={onContextMenu}
      className={cn(
        'flex min-w-0 flex-col gap-2 rounded-xl bg-sel/40 p-3.5 @6xl:flex-1 @6xl:basis-0',
        '@3xl:group-data-[tight]/chain:flex-1 @3xl:group-data-[tight]/chain:basis-0',
        className,
      )}
    >
      <div className="flex min-h-8 min-w-0 items-center gap-2.5">
        <span className={cn('grid h-8 w-8 shrink-0 place-items-center rounded-lg', TILE[tone])}>
          <Icon className="h-[18px] w-[18px]" />
        </span>
        <h3 className="min-w-0 truncate text-body font-semibold">{title}</h3>
        {pill}
        {tools && <div className="ml-auto flex shrink-0 items-center gap-0.5">{tools}</div>}
      </div>
      {main && <div className="min-w-0 truncate font-mono text-heading">{main}</div>}
      {children && <div className="min-w-0 text-footnote leading-relaxed text-muted">{children}</div>}
      {actions && <div className="mt-auto flex flex-wrap items-center gap-2 pt-1">{actions}</div>}
    </section>
  )
}

/** 链路上还空着的一个位置：虚线框，点它把这一段加上（代理链路里还没有静态 IP 时） */
export function ChainAdd({
  title,
  children,
  onClick,
  ...data
}: {
  title: string
  /** 加了有什么用 */
  children: ReactNode
  onClick: (e: MouseEvent<HTMLButtonElement>) => void
  [k: `data-${string}`]: string | undefined
}) {
  return (
    <button
      {...data}
      type="button"
      onClick={onClick}
      className={cn(
        'group/add flex min-w-0 cursor-pointer flex-col gap-2 rounded-xl border border-dashed border-line-strong p-3.5 text-left',
        'hover:border-accent hover:bg-accent-soft/40 @6xl:flex-1 @6xl:basis-0',
        '@3xl:group-data-[tight]/chain:flex-1 @3xl:group-data-[tight]/chain:basis-0',
      )}
    >
      <span className="flex min-h-8 min-w-0 items-center gap-2.5">
        <span className="grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-sel text-muted group-hover/add:bg-accent-soft group-hover/add:text-accent-text">
          <Plus className="h-[18px] w-[18px]" />
        </span>
        <span className="min-w-0 truncate text-body font-semibold">{title}</span>
      </span>
      <span className="min-w-0 text-footnote leading-relaxed text-muted">{children}</span>
    </button>
  )
}

const LINE: Record<StatusTone, string> = {
  ok: 'border-solid border-success',
  run: 'border-dashed border-run',
  wait: 'border-dashed border-warning',
  err: 'border-dashed border-danger',
  idle: 'border-dashed border-line-strong',
}
const HEAD: Record<StatusTone, string> = {
  ok: 'text-success',
  run: 'text-run',
  wait: 'text-warning',
  err: 'text-danger',
  idle: 'text-subtle',
}

/** 两个端点之间的线：通了是实线，没通是虚线、断了带 ×（不只靠颜色分）；线上写走的端口 */
export function ChainLink({ tone, label, title }: { tone: StatusTone; label?: string; title: string }) {
  const Head = tone === 'err' ? X : ChevronRight
  return (
    // 和端点标题行的图标对齐：上内边距 14px + 半个图标 16px
    <div
      role="img"
      aria-label={title}
      title={title}
      className={cn(
        'relative hidden h-[60px] w-16 shrink-0 items-center px-1.5 @6xl:flex',
        '@3xl:group-data-[tight]/chain:flex @3xl:group-data-[tight]/chain:w-7 @5xl:group-data-[tight]/chain:w-14',
      )}
      data-chain-link={tone}
    >
      {label && (
        <span className="absolute inset-x-0 top-2.5 text-center font-mono text-caption text-subtle">{label}</span>
      )}
      <span className={cn('h-0 flex-1 border-t', LINE[tone])} />
      <Head className={cn('-ml-1.5 h-3.5 w-3.5 shrink-0', HEAD[tone])} />
    </div>
  )
}
