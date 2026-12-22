import type { ReactNode } from 'react'
import type { LucideIcon } from 'lucide-react'
import { cn } from '@/lib/utils'

/** 空态的上下留白：各处历史尺寸不同，按档位取，默认 lg（px-4 py-8） */
const PADDING = {
  sm: 'px-4 py-5',
  md: 'px-4 py-6',
  lg: 'px-4 py-8',
  xl: 'px-4 py-10',
  square: 'p-6',
} as const

export type EmptyPanelSize = keyof typeof PADDING

/**
 * 空态：虚线框里一句说明，需要时把按钮一起放进 children。
 * 边框、字号、字色只在这里定义，各处只挑留白档位；个别差异（行高、hover、窄一点的左右留白）用 className 补。
 */
export function EmptyPanel({
  size = 'lg',
  as = 'p',
  onClick,
  className,
  children,
}: {
  size?: EmptyPanelSize
  /** 渲染成哪个元素：说明用 p，里面还有按钮用 div，整块可点用 button */
  as?: 'p' | 'div' | 'button'
  /** as="button" 时的点击 */
  onClick?: () => void
  className?: string
  children: ReactNode
}) {
  const cls = cn(
    'rounded-(--c-empty-radius) border border-(--c-empty-border) bg-(--c-empty-bg) text-center text-body text-subtle',
    PADDING[size],
    className,
  )
  if (as === 'button')
    return (
      <button type="button" className={cls} onClick={onClick}>
        {children}
      </button>
    )
  if (as === 'div') return <div className={cls}>{children}</div>
  return <p className={cls}>{children}</p>
}

/**
 * 填满一栏的空态：图标、标题、说明居中，占满父元素剩下的高度（父元素要是 flex 列）。
 * 整栏都空着时用它；一段内容里的小空态用上面的 EmptyPanel
 */
export function PaneEmpty({
  icon: Icon,
  art,
  title,
  className,
  children,
  ...data
}: {
  /** 不给 art 时画它 */
  icon?: LucideIcon
  /** 自己的插图，代替图标（网盘的一叠文件） */
  art?: ReactNode
  title: string
  className?: string
  /** 标题下面的说明，可以带按钮、示例 */
  children?: ReactNode
  [k: `data-${string}`]: string | undefined
}) {
  return (
    <div
      {...data}
      className={cn('flex min-h-[260px] flex-1 flex-col items-center justify-center p-8 text-center', className)}
    >
      {art ??
        (Icon && (
          <span className="grid h-12 w-12 place-items-center rounded-xl bg-accent-soft text-accent-text">
            <Icon className="h-6 w-6" />
          </span>
        ))}
      <h3 className="mt-4 text-heading font-semibold">{title}</h3>
      {children && <div className="mt-2 max-w-xl text-body leading-relaxed text-muted">{children}</div>}
    </div>
  )
}
