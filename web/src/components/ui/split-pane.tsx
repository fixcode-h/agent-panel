import { useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { t } from '@shared/i18n'
import { cn } from '@/lib/utils'
import { local } from '@/lib/prefs'

/**
 * 可拖动的分栏宽度（照面板 web/src/components/ui/resize.tsx 的 usePaneWidth / ResizeHandle，插件不能 import 面板源码，
 * 这里按同样的手感和样式写一份）。宽度记在本机（lib/prefs 的 local，设置里「记住的界面状态」能重置），下次打开还是这个宽度；没拖过时用 def（可以是百分比），
 * 窗口多宽都按比例分。双击拖动条恢复默认。
 */
function stored(key: string) {
  return Number(local.get(`pane:${key}`)) || 0
}

/** 记住的尺寸（设置 →「资源查看布局」列出、重置用）：没拖过是 0 */
export const storedPane = stored

/** 清掉记住的尺寸（设置页「重置」）：已经打开的页面下次挂载时回到默认 */
export function forgetPane(key: string) {
  local.remove(`pane:${key}`)
}

/**
 * axis：x 是左右分栏的宽度（默认），y 是上下分栏的高度（usePaneHeight）。
 * 两种记在同一张表里（键不同），拖动条按 pane.axis 决定量宽还是量高
 */
export function usePane(key: string, def: string, min: number, axis: 'x' | 'y' = 'x') {
  const [w, setW] = useState(() => stored(key) || undefined)
  const [dragging, setDragging] = useState(false)
  const save = (n: number | undefined) => {
    if (n) local.set(`pane:${key}`, String(Math.round(n)))
    else local.remove(`pane:${key}`)
  }
  /** 写进 CSS 变量的宽度：拖过用像素，没拖过用默认值 */
  const size = w ? `${w}px` : def
  return {
    size,
    min,
    axis,
    dragging,
    setDragging,
    set: (n: number) => setW(Math.round(n)),
    save,
    reset: () => {
      setW(undefined)
      save(undefined)
    },
    /** 放到栏上的 style：宽度和上限走 CSS 变量，只在大屏分栏时生效（窄屏上下排，宽度不管） */
    style: (max: string) =>
      axis === 'x'
        ? ({ '--pane-w': size, '--pane-max': max } as CSSProperties)
        : ({ '--pane-h': size, '--pane-hmax': max } as CSSProperties),
  }
}

/** 上下分栏的高度（资源查看页的动画时间轴、控件树下面的动画列表）：和 usePane 一样记在本机、双击恢复 */
export const usePaneHeight = (key: string, def: string, min: number) => usePane(key, def, min, 'y')

type Pane = ReturnType<typeof usePane>

/**
 * 分栏的外框：栏和栏贴边、中间一道细线（用户 2026-11-11：不要圆角卡片和间距，细线分割，能拖动调大小）。
 * 窄屏上下排、整块滚，栏之间横线；lg 以上左右排，各栏自己滚，竖线就是拖动条
 */
export const SPLIT_ROW =
  'flex min-h-0 flex-1 flex-col divide-y divide-line overflow-auto lg:flex-row lg:divide-y-0 lg:overflow-hidden'
/** 上下堆叠的几块（设置、概览、监视）：贴边排，块之间一道横线，整页滚 */
export const STACK = 'flex min-h-0 flex-1 flex-col divide-y divide-line overflow-auto'
/** 定宽的那一栏（宽度、上限来自 usePane().style） */
export const PANE_FIXED = 'shrink-0 lg:w-(--pane-w) lg:max-w-(--pane-max)'
/** 占满剩下宽度的那一栏 */
export const PANE_FILL = 'min-w-0 lg:flex-1'
/** 上下分栏里定高的那一块（高度、上限来自 usePaneHeight().style）；窄屏整块滚时给个最小高度 */
export const PANE_FIXED_H = 'shrink-0 min-h-48 lg:min-h-0 lg:h-(--pane-h) lg:max-h-(--pane-hmax)'
/** 上下分栏里占满剩下高度的那一块 */
export const PANE_FILL_H = 'min-h-0 lg:flex-1'

/**
 * 两栏中间的拖动条。
 * - 默认放在两栏之间，就是那道 1px 的分隔线（左右各多 3px 好按住，用负边距不占位置），悬停、拖动时变强调色；只在 lg 以上分栏时出现。
 * - edge：贴在侧栏右边缘（父元素要 relative），md 以上出现，用于页面最左边的分区栏。
 * paneRef 指向被拖的那一栏：开始拖时量它现在的实际宽度（默认值可能是百分比）。
 * side：被拖的栏在拖动条哪一边；在右边（例如控制台的变量栏）往左拖变宽。
 * reserve：同一行里其他东西至少要留的宽度，拖动上限 = 容器内宽 - reserve，和 CSS 上限算法一致。
 * show：什么时候出现（默认窗口 lg 以上）；按容器宽度分栏的（下面的 SplitPanes）传容器查询的类。
 */
export function SplitHandle({
  pane,
  paneRef,
  side = 'left',
  reserve,
  edge,
  show = 'lg:block',
}: {
  pane: Pane
  paneRef: { current: HTMLElement | null }
  side?: 'left' | 'right'
  reserve: () => number
  edge?: boolean
  show?: string
}) {
  const start = useRef<{ x: number; w: number; max: number } | null>(null)
  // 竖向（上下分栏）：side=left 表示被拖的块在拖动条上面，往下拖变高；right 表示在下面，往上拖变高
  const y = pane.axis === 'y'
  const dir = side === 'left' ? 1 : -1
  const at = (e: { clientX: number; clientY: number }) => (y ? e.clientY : e.clientX)
  const sizeOf = () => {
    const r = paneRef.current?.getBoundingClientRect()
    return (y ? r?.height : r?.width) ?? 0
  }
  const limits = () => {
    const box = paneRef.current?.parentElement
    if (!box) return Infinity
    const cs = getComputedStyle(box)
    return y
      ? box.clientHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom) - reserve()
      : box.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight) - reserve()
  }
  const clamp = (n: number, max: number) => Math.max(pane.min, Math.min(Math.max(pane.min, max), n))
  const nudge = (d: number) => pane.set(clamp(sizeOf() + d, limits()))
  const [less, more] = y ? ['ArrowUp', 'ArrowDown'] : ['ArrowLeft', 'ArrowRight']
  const cursor = y ? 'cursor-row-resize' : 'cursor-col-resize'
  return (
    <div
      role="separator"
      aria-orientation={y ? 'horizontal' : 'vertical'}
      aria-label={y ? t('拖动调整高度') : t('拖动调整宽度')}
      tabIndex={0}
      title={y ? t('拖动调整高度，双击恢复默认') : t('拖动调整宽度，双击恢复默认')}
      onPointerDown={(e) => {
        e.preventDefault()
        e.currentTarget.setPointerCapture(e.pointerId)
        start.current = { x: at(e), w: sizeOf(), max: limits() }
        pane.setDragging(true)
      }}
      onPointerMove={(e) => {
        const s = start.current
        if (s) pane.set(clamp(s.w + dir * (at(e) - s.x), s.max))
      }}
      onPointerUp={(e) => {
        const s = start.current
        if (!s) return
        start.current = null
        pane.setDragging(false)
        const n = clamp(s.w + dir * (at(e) - s.x), s.max)
        pane.set(n)
        pane.save(n)
      }}
      onDoubleClick={pane.reset}
      onKeyDown={(e) => {
        const step = e.shiftKey ? 40 : 10
        if (e.key === less) nudge(-dir * step)
        else if (e.key === more) nudge(dir * step)
        else return
        e.preventDefault()
      }}
      onKeyUp={(e) => {
        if (e.key === less || e.key === more) pane.save(sizeOf() || undefined)
      }}
      className={cn(
        'group outline-none',
        cursor,
        edge
          ? 'absolute inset-y-0 -right-[3px] z-20 hidden w-[6px] md:block'
          : y
            ? cn('relative z-10 -my-[3px] hidden h-[7px] shrink-0 self-stretch', show)
            : cn('relative z-10 -mx-[3px] hidden w-[7px] shrink-0 self-stretch', show),
      )}
    >
      <span
        className={cn(
          'absolute transition-colors',
          y ? 'inset-x-0 top-[3px] h-px' : 'inset-y-0',
          !y && (edge ? 'right-[2px] w-[2px]' : 'left-[3px] w-px'),
          pane.dragging
            ? 'bg-accent'
            : cn(!edge && 'bg-line', 'group-hover:bg-accent/60 group-focus-visible:bg-accent/60'),
        )}
      />
      {/* 拖动时盖一层透明遮罩：鼠标经过属性表、截图时不丢事件，光标也一直是拖动箭头 */}
      {pane.dragging && <span className={cn('fixed inset-0 z-50', cursor)} />}
    </div>
  )
}

/** 容器多宽时左右排（Tailwind 要看得到完整类名，所以按档写死）：md 768px、lg 1024px、xl 1280px */
const SPLIT_AT = {
  md: {
    row: '@3xl:flex-row @3xl:overflow-hidden',
    col: '@3xl:overflow-y-auto',
    fill: '@3xl:min-w-0 @3xl:flex-1',
    fixed: '@3xl:w-(--pane-w) @3xl:max-w-(--pane-max) @3xl:border-0',
    handle: '@3xl:block',
  },
  lg: {
    row: '@5xl:flex-row @5xl:overflow-hidden',
    col: '@5xl:overflow-y-auto',
    fill: '@5xl:min-w-0 @5xl:flex-1',
    fixed: '@5xl:w-(--pane-w) @5xl:max-w-(--pane-max) @5xl:border-0',
    handle: '@5xl:block',
  },
  xl: {
    row: '@7xl:flex-row @7xl:overflow-hidden',
    col: '@7xl:overflow-y-auto',
    fill: '@7xl:min-w-0 @7xl:flex-1',
    fixed: '@7xl:w-(--pane-w) @7xl:max-w-(--pane-max) @7xl:border-0',
    handle: '@7xl:block',
  },
} as const

/**
 * 铺满父元素的两栏：一栏定宽（能拖、记在本机、双击恢复），另一栏占满剩下的宽度；栏之间一道细线，各栏自己滚。
 * 按父元素的宽度而不是窗口宽度切换（左边可能还有侧栏和列表）：窄了上下排、整块滚。
 * 要三栏就在 children 里再套一个。父元素要是 flex 列（SplitPanes 自己占满 flex-1）
 */
export function SplitPanes({
  id,
  at = 'lg',
  side = 'right',
  size,
  min,
  mainMin,
  pane: content,
  paneClassName,
  className,
  children,
}: {
  /** 宽度记在本机用的键，发布后不改 */
  id: string
  at?: keyof typeof SPLIT_AT
  /** 定宽的那一栏在哪边 */
  side?: 'left' | 'right'
  /** 定宽那一栏没拖过时的宽度（可以是百分比） */
  size: string
  min: number
  /** 占满的那一栏至少留多宽，拖动时不会把它挤没 */
  mainMin: number
  /** 定宽那一栏的内容 */
  pane: ReactNode
  paneClassName?: string
  className?: string
  /** 占满的那一栏 */
  children: ReactNode
}) {
  const pane = usePane(id, size, min)
  const ref = useRef<HTMLDivElement>(null)
  const c = SPLIT_AT[at]
  const fixed = (
    <div
      ref={ref}
      style={pane.style(`calc(100% - ${mainMin}px)`)}
      className={cn(
        'flex min-w-0 shrink-0 flex-col',
        side === 'left' ? 'border-b' : 'border-t',
        c.col,
        c.fixed,
        paneClassName,
      )}
    >
      {content}
    </div>
  )
  const handle = <SplitHandle pane={pane} paneRef={ref} side={side} reserve={() => mainMin} show={c.handle} />
  return (
    <div className={cn('@container flex min-h-0 min-w-0 flex-1 flex-col', className)}>
      <div className={cn('flex min-h-0 min-w-0 flex-1 flex-col md:overflow-y-auto', c.row)} data-split-panes={id}>
        {side === 'left' && fixed}
        {side === 'left' && handle}
        <div className={cn('flex min-w-0 shrink-0 flex-col', c.col, c.fill)}>{children}</div>
        {side === 'right' && handle}
        {side === 'right' && fixed}
      </div>
    </div>
  )
}
