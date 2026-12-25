import { ChevronRight } from 'lucide-react'
import { cliColor } from '@/lib/cli-style'
import { cn } from '@/lib/utils'

/** 页面外框的对齐：默认居中（多数页面），靠左给内容本身要横向铺开、以左缘为准的页面用 */
export type PageAlign = 'center' | 'left'

/** 页面外层：标题、说明、右上角操作、内容 */
export function PageFrame({
  title,
  back,
  intro,
  actions,
  align = 'center',
  children,
}: {
  title: string
  /** 从哪一页进来的（「知识 ›」）：标题上面一行，点了回去 */
  back?: { label: string; onClick: () => void }
  intro: string
  actions?: React.ReactNode
  /** left：页头、说明和内容共用同一条左边缘，整页靠左；默认居中，其它页面不受影响 */
  align?: PageAlign
  children: React.ReactNode
}) {
  return (
    <main className="flex min-w-0 flex-1 flex-col md:h-full md:overflow-y-auto">
      <div
        className={cn(
          'flex w-full flex-col gap-5 px-4 pt-6 pb-12 md:px-8 md:pt-8',
          align === 'left' ? 'mr-auto max-w-[1100px]' : 'mx-auto max-w-[900px]',
        )}
      >
        <header className="flex flex-wrap items-start gap-3">
          {/* 标题留够宽度，按钮放不下就整行换到下面：手机上不会挤成一个字一行 */}
          <div className="min-w-0 grow basis-64">
            {back && (
              <button
                type="button"
                onClick={back.onClick}
                className="mb-0.5 flex cursor-pointer items-center gap-0.5 text-footnote text-subtle transition-colors hover:text-fg"
              >
                {back.label}
                <ChevronRight className="h-3 w-3" aria-hidden />
              </button>
            )}
            <h1 className="text-lg font-semibold">{title}</h1>
            <p className="mt-1 max-w-[620px] text-body leading-relaxed text-muted">{intro}</p>
          </div>
          <div className="flex max-w-full flex-wrap items-center gap-2">{actions}</div>
        </header>
        {children}
      </div>
    </main>
  )
}

/** CLI 的小标签：标识色的点加名字 */
export function CliTag({
  id,
  name,
  onClick,
  className,
}: {
  id: string
  name: string
  onClick?: () => void
  className?: string
}) {
  const body = (
    <>
      <span className="h-2 w-2 shrink-0 rounded-full" style={{ background: cliColor(id) }} />
      {name}
    </>
  )
  const cls = cn(
    'inline-flex items-center gap-1.5 rounded-full bg-sel/70 px-2 py-px text-caption text-muted',
    onClick && 'cursor-pointer hover:bg-sel hover:text-fg',
    className,
  )
  return onClick ? (
    <button type="button" onClick={onClick} className={cls}>
      {body}
    </button>
  ) : (
    <span className={cls}>{body}</span>
  )
}
