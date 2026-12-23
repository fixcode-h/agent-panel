import { createContext, useContext, type ReactNode } from 'react'
import { CircleAlert } from 'lucide-react'
import { cn } from '@/lib/utils'
import type { ToolDef } from '../registry'

/** 正在看的工具：页面（ToolsPage）给，标题条按它画图标、名字和说明，各工具不用再写一遍 */
export const ToolCtx = createContext<ToolDef | null>(null)

/**
 * 小工具页右侧的外框，每个工具都用它，页头才一致：最上面一条标题（图标、名字、状态、说明、右边的操作），
 * 下面整块铺满（用户 2026-12-22：不要右边留一大片空），由工具自己分栏、自己滚。
 * 分栏用 components/ui/split-pane 的 SplitPanes，栏里分小节用 PaneSection，整栏空着用 PaneEmpty。
 * 手机宽度没有固定高度，整页往下滚
 */
export function ToolFrame({
  status,
  notice,
  actions,
  className,
  children,
}: {
  /** 名字右边的状态胶囊 */
  status?: ReactNode
  /** 标题条下面整宽的一条红字：配置文件坏了这种整页都受影响的事（各工具概览里的 configNotice） */
  notice?: string
  /** 标题条右端的按钮 */
  actions?: ReactNode
  className?: string
  children?: ReactNode
}) {
  const tool = useContext(ToolCtx)
  return (
    <main className="@container flex min-w-0 flex-1 flex-col md:h-full md:overflow-hidden" data-tool-frame={tool?.id}>
      <header className="flex min-h-13 shrink-0 flex-wrap items-center gap-x-3 gap-y-2 border-b px-4 py-2 md:px-5">
        {tool && (
          <>
            <span className="grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-accent-soft text-accent-text">
              <tool.icon className="h-[18px] w-[18px]" />
            </span>
            <h2 className="shrink-0 text-heading font-semibold">{tool.label()}</h2>
          </>
        )}
        {status}
        {/* 说明只在放得下时写：窄了先让给状态和按钮，左边列表里也有这一句 */}
        {tool && (
          <p className="hidden min-w-0 flex-1 truncate text-footnote text-subtle @3xl:block" title={tool.desc()}>
            {tool.desc()}
          </p>
        )}
        {actions && <div className="ml-auto flex shrink-0 flex-wrap items-center gap-2">{actions}</div>}
      </header>
      {notice && (
        <div
          className="flex shrink-0 items-start gap-3 border-b bg-danger/8 px-4 py-2.5 text-danger md:px-5"
          role="alert"
          data-tool-notice
        >
          <CircleAlert className="mt-0.5 h-4 w-4 shrink-0" />
          {/* 里面有备份文件的路径：整段都能选中复制，放不下就在路径中间折行 */}
          <p className="min-w-0 text-body break-words whitespace-pre-line select-text">{notice}</p>
        </div>
      )}
      <div className={cn('flex min-h-0 min-w-0 flex-1 flex-col', className)}>{children}</div>
    </main>
  )
}

/**
 * 栏里的一个小节：标题行（右边可以放按钮）+ 内容，小节之间一道细线。
 * 铺满的页面不用一张张圆角卡片拼，靠分栏和细线分区。
 */
export function PaneSection({
  title,
  hint,
  actions,
  grow,
  className,
  children,
  ...data
}: {
  title: ReactNode
  /** 标题后面的一句小字 */
  hint?: ReactNode
  actions?: ReactNode
  /** 占满这一栏剩下的高度（日志、列表这类越高越好的） */
  grow?: boolean
  className?: string
  children?: ReactNode
  [k: `data-${string}`]: string | undefined
}) {
  return (
    <section
      {...data}
      className={cn(
        // 小节自己是容器：里面的栅格按这一栏多宽排，不看窗口
        '@container flex min-w-0 shrink-0 flex-col gap-3 border-b px-4 py-4 last:border-b-0 md:px-5',
        grow && 'flex-1',
        className,
      )}
    >
      <div className="flex min-h-7 flex-wrap items-center gap-x-3 gap-y-1">
        <h3 className="shrink-0 text-body font-semibold">{title}</h3>
        {hint && <span className="min-w-0 text-caption text-subtle">{hint}</span>}
        {actions && <div className="ml-auto flex shrink-0 items-center gap-1.5">{actions}</div>}
      </div>
      {children}
    </section>
  )
}
