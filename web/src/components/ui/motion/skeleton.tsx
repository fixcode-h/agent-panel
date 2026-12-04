import { useEffect, useRef, type ReactNode } from 'react'
import { cn } from '@/lib/utils'

/** 一块占位：宽高自己给（className 或 style） */
export function SkeletonBlock({ className, style }: { className?: string; style?: React.CSSProperties }) {
  return <span aria-hidden className={cn('skeleton-block', className)} style={style} />
}

/** 宽度轮着用，几行占位看起来不像一个模子刻的 */
const WIDTHS = ['62%', '48%', '55%', '70%', '42%']

/**
 * 列表还没取回来时的占位行（ADR 0097）：图标块 + 一长一短两条 + 右边一个标签块，
 * 高度和真实的列表行一样（row 传行高），数据到了换成真实内容时不跳。
 * 设置里关了「加载骨架」时只留静止的占位，不扫光。
 */
export function Skeleton({
  rows = 3,
  rowHeight = 44,
  icon = true,
  tag = true,
  sub = true,
  className,
  label,
}: {
  rows?: number
  rowHeight?: number
  icon?: boolean
  tag?: boolean
  /** 第二行小字 */
  sub?: boolean
  className?: string
  /** 读屏名，默认「加载中」 */
  label?: string
}) {
  return (
    <div role="status" aria-label={label} aria-busy className={cn('flex flex-col', className)}>
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="flex items-center gap-3 px-2.5" style={{ height: rowHeight }}>
          {icon && <SkeletonBlock className="h-7 w-7 shrink-0 rounded-lg" />}
          <span className="flex min-w-0 flex-1 flex-col gap-1.5">
            <SkeletonBlock className="h-2.5" style={{ width: WIDTHS[i % WIDTHS.length] }} />
            {sub && <SkeletonBlock className="h-2 w-[18%]" />}
          </span>
          {tag && <SkeletonBlock className="h-4 w-14 shrink-0 rounded-full" />}
        </div>
      ))}
    </div>
  )
}

/**
 * 加载中显示占位，加载完换成内容并淡入一下（只在真的从「加载中」变过来时淡入，本来就有数据的不闪）
 */
export function Loadable({
  loading,
  skeleton,
  children,
  className,
}: {
  loading: boolean
  skeleton: ReactNode
  children: ReactNode
  className?: string
}) {
  const wasLoading = useRef(loading)
  const fadeIn = wasLoading.current && !loading
  useEffect(() => {
    if (loading) wasLoading.current = true
  }, [loading])
  if (loading) return <>{skeleton}</>
  return <div className={cn(fadeIn && 'load-in', className)}>{children}</div>
}
