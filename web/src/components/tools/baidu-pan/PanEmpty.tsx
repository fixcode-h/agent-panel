import type { ReactNode } from 'react'
import { TriangleAlert } from 'lucide-react'
import { PaneEmpty } from '@/components/ui/empty-panel'
import { FileTypeIcon } from '@/components/ui/file-type-icon'

/** 一叠歪着放的文件图标：空状态和连接引导的插图 */
export function PanStack() {
  return (
    <span aria-hidden className="relative block h-20 w-32">
      <FileTypeIcon name="a.mp4" className="absolute top-3 left-2 h-12 w-12 -rotate-12 opacity-90" />
      <FileTypeIcon name="a.png" className="absolute top-3 right-2 h-12 w-12 rotate-12 opacity-90" />
      <FileTypeIcon name="a" isDir className="absolute bottom-0 left-1/2 h-16 w-16 -translate-x-1/2" />
    </span>
  )
}

/** 网盘各个视图的空状态：共用的整栏空态换上文件插图；没读出来时是警告图标 */
export function PanEmpty({
  failed,
  compact,
  title,
  children,
  action,
}: {
  failed?: boolean
  /** 下面还接着别的内容：只占自己的高度，不撑满把它们挤到最底下 */
  compact?: boolean
  title: string
  children?: ReactNode
  action?: ReactNode
}) {
  return (
    <PaneEmpty
      data-pan-empty=""
      title={title}
      className={compact ? 'min-h-0 flex-none pt-20 pb-12' : undefined}
      art={
        failed ? (
          <span className="grid h-12 w-12 place-items-center rounded-xl bg-warning/12 text-warning">
            <TriangleAlert className="h-6 w-6" />
          </span>
        ) : (
          <PanStack />
        )
      }
    >
      {children}
      {action && <div className="mt-4">{action}</div>}
    </PaneEmpty>
  )
}
