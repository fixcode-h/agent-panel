import { Fragment, useMemo } from 'react'
import { waitersOf } from '@shared/conv-watch'
import { useNav, useTasks } from '@/lib/data'
import { cn } from '@/lib/utils'
import './builtin'
import { shownStatusItems, type StatusDockCtx, type StatusDockItem } from './registry'

/**
 * 输入框上方的状态条（ADR 0097 二期，用户 2026-12-04 选方案 A「一行摘要」）：
 * 计划、子任务、子对话、分支这些以前各占一行、四种样子，现在收成和输入框对齐的一行，
 * 每项是一个可点的小入口，点开在上方弹详情（弹层以整条为基准往上弹，左边和输入框对齐）。
 * 项目由注册表（./registry）决定，这里只负责排版：左边一批按顺序排、项之间一道细竖线，右边一批靠右
 */
export function StatusDock({ ctx: base, className }: { ctx: StatusDockCtx; className?: string }) {
  // 在等这个对话的别的对话（ADR 0098）：列表摘要带着还在等的记录。在这里订阅任务列表，不让整个输入区跟着重渲染
  const { tasks } = useTasks()
  const { go } = useNav()
  const id = base.task.id
  const waitedBy = useMemo(() => waitersOf(tasks, id), [tasks, id])
  const ctx: StatusDockCtx = {
    ...base,
    waitedBy: base.waitedBy ?? waitedBy,
    onOpenTask: base.onOpenTask ?? ((tid) => go({ page: 'projects', id: base.task.projectId, sub: tid })),
  }
  const { start, end } = shownStatusItems(ctx)
  if (!start.length && !end.length) return null
  const cell = (x: StatusDockItem, i: number) => (
    <Fragment key={x.id}>
      {i > 0 && <span aria-hidden className="h-3.5 w-px shrink-0 bg-line" />}
      {/* data-status-row：界面检查按它找每一项（以前每项一行，名字沿用） */}
      <div
        data-status-row={x.id}
        className={cn(
          'flex items-center', // 能压的项（子任务、子对话）窄时已收成图标 + 个数，留够这点宽度，压掉的只是后面的说明
          x.shrink ? 'min-w-16 shrink' : 'shrink-0',
        )}
      >
        {x.render(ctx)}
      </div>
    </Fragment>
  )
  return (
    <div className={cn('shrink-0 px-3 md:px-6', className)}>
      {/* @container/dock：状态条窄时各项把文字标签收成图标 + 个数（@max-3xl/dock:），整条保持一行（用户 2026-12-04） */}
      <div className="@container/dock relative mx-auto max-w-(--content-w)">
        <div
          data-status-dock
          // 左内边距 1 加上各项按钮自己的 px-1.5，正好和输入框文字左对齐
          className="mb-1 flex min-h-8 min-w-0 flex-nowrap items-center gap-1.5 px-1 text-body"
        >
          {/* 实在放不下时从右边裁掉（计划后面的说明先被压掉）；各项的弹层以外层为基准，不受这里的裁切 */}
          <div className="flex min-w-0 flex-1 items-center gap-1.5 overflow-hidden">{start.map(cell)}</div>
          {/* 右边一批（分支）先让：分支名截断，不压到左边的项上 */}
          {end.length > 0 && <div className="flex shrink-0 items-center gap-1.5">{end.map(cell)}</div>}
        </div>
      </div>
    </div>
  )
}
