import { useState, type MouseEvent, type ReactNode } from 'react'
import { ChevronRight } from 'lucide-react'
import { cn } from '@/lib/utils'
import { Card } from './card'
import { Checkbox } from './checkbox'
import { Collapse } from './collapse'

/**
 * 分组勾选表：一行一组、展开看组里每一项，右边每个对象（Agent、项目……）一列勾选框。
 * 勾一组就是整组一起勾，只勾了一部分时画横线、再点一次全勾上；勾不了的灰掉，原因写在行里。
 * 只管怎么画和「点了哪几项」：三态、联动、存盘都由调用方算好喂进来（第一个用的是设置 →「挂载到 Agent」）。
 */
export interface PickCell {
  state: 'all' | 'some' | 'none'
  /** 勾不了：灰掉 */
  disabled?: boolean
  /** 悬停说明，多半是勾不了的原因 */
  title?: string
}

export interface PickColumn {
  id: string
  label: string
  /** 名字前面的色点 */
  color?: string
  /** 名字下面一行小字（「没挂载」） */
  note?: string
}

export interface PickRow {
  id: string
  /** 读屏名，也是默认显示的名字 */
  name: string
  /** 名字换成别的画法（能点开的链接） */
  title?: ReactNode
  /** 名字用等宽字（技能名、工具名） */
  mono?: boolean
  /** 行首的类型小标签 */
  tag?: ReactNode
  /** 名字后面的小标签 */
  extra?: ReactNode
  desc?: ReactNode
  /** 用不了、部分列用不了的原因：不藏进悬停提示，手机上也看得到 */
  reason?: ReactNode
  /** 整行都用不了：名字和说明也淡下去 */
  muted?: boolean
  /** 说明和勾选框之间的操作按钮 */
  action?: ReactNode
  onContextMenu?: (e: MouseEvent) => void
  /** 列 id → 这一格 */
  cells: Readonly<Record<string, PickCell>>
  /** 不是勾选的行（PickExtra）：列 id → 这一格里放的按钮或状态 */
  slots?: Readonly<Record<string, ReactNode>>
}

/** 组里另外的一小段：跟着组一起展开、和上面的列对齐，但不是勾选，整组勾选不算它 */
export interface PickExtra {
  title: string
  desc?: ReactNode
  rows: PickRow[]
}

export interface PickGroup {
  id: string
  name: string
  /** 名字后面的小字（「11 项」） */
  count?: string
  extra?: ReactNode
  desc?: ReactNode
  cells: Readonly<Record<string, PickCell>>
  rows: PickRow[]
  more?: PickExtra
}

/** 勾选框那几列的宽度：表头、组、项三种行共用，对得齐 */
const COL = 'w-14 shrink-0 sm:w-24'

export function PickMatrix({
  label,
  head,
  columns,
  groups,
  defaultOpen = [],
  onPick,
}: {
  /** 整张表的读屏名 */
  label: string
  /** 第一列的表头 */
  head: string
  columns: PickColumn[]
  groups: PickGroup[]
  /** 一开始展开的组 */
  defaultOpen?: string[]
  /** 点了一格：点组时 ids 是组里这一列能勾的所有项 */
  onPick: (column: string, ids: string[], on: boolean) => void
}) {
  const [open, setOpen] = useState<ReadonlySet<string>>(() => new Set(defaultOpen))
  const toggle = (id: string) =>
    setOpen((s) => {
      const next = new Set(s)
      if (!next.delete(id)) next.add(id)
      return next
    })
  return (
    // overflow-clip 而不是 hidden：hidden 会让卡片自己变成滚动容器，表头就吸不住了
    <Card role="group" aria-label={label} className="flex flex-col divide-y overflow-clip">
      {/* 实底，不用毛玻璃：backdrop-filter 不认 overflow-clip 的圆角，卡片上面两个角会被它盖成直角 */}
      <div className="sticky top-0 z-10 flex items-center bg-(--c-card-bg) text-footnote text-subtle">
        <span className="min-w-0 flex-1 py-2.5 pl-4">{head}</span>
        {columns.map((c) => (
          <span key={c.id} className={cn(COL, 'flex flex-col items-center gap-0.5 px-1 py-2 text-center')}>
            <span className="flex items-center gap-1.5 text-caption leading-tight font-medium text-fg sm:text-footnote">
              {c.color && (
                <span className="hidden h-2 w-2 shrink-0 rounded-full sm:block" style={{ background: c.color }} />
              )}
              {c.label}
            </span>
            {c.note && <span className="text-micro leading-tight">{c.note}</span>}
          </span>
        ))}
      </div>
      {groups.map((g) => {
        const shown = open.has(g.id)
        const cell = (c: PickColumn) => (
          <Cell
            key={c.id}
            name={g.name}
            column={c}
            cell={g.cells[c.id]}
            onPick={(on) =>
              onPick(
                c.id,
                g.rows.filter((r) => !r.cells[c.id]?.disabled).map((r) => r.id),
                on,
              )
            }
          />
        )
        return (
          <div key={g.id} data-pick-group={g.id} className="flex flex-col">
            <div className="flex items-center">
              <button
                type="button"
                aria-expanded={shown}
                onClick={() => toggle(g.id)}
                className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 py-3 pl-4 text-left outline-none focus-visible:ring-[3px] focus-visible:ring-focus-soft focus-visible:ring-inset"
              >
                <ChevronRight
                  className={cn('h-3.5 w-3.5 shrink-0 text-subtle transition-transform', shown && 'rotate-90')}
                />
                <span className="flex min-w-0 flex-col gap-0.5">
                  <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                    <span className="text-prose font-medium">{g.name}</span>
                    {g.count && <span className="text-footnote text-subtle">{g.count}</span>}
                    {g.extra}
                  </span>
                  {g.desc && <span className="text-footnote leading-relaxed text-subtle">{g.desc}</span>}
                </span>
              </button>
              {columns.map(cell)}
            </div>
            <Collapse open={shown}>
              <ul className="flex flex-col border-t bg-sel/40 py-1.5">
                {g.rows.map((r) => (
                  <Row key={r.id} row={r} columns={columns} onPick={onPick} />
                ))}
              </ul>
              {g.more && <Extra more={g.more} columns={columns} onPick={onPick} />}
            </Collapse>
          </div>
        )
      })}
    </Card>
  )
}

function Extra({
  more,
  columns,
  onPick,
}: {
  more: PickExtra
  columns: PickColumn[]
  onPick: (column: string, ids: string[], on: boolean) => void
}) {
  return (
    <section aria-label={more.title} className="flex flex-col border-t bg-sel/40 pt-3 pb-1.5">
      <div className="flex flex-col gap-0.5 px-4 pb-1 sm:pl-9">
        <h5 className="text-footnote font-medium text-fg">{more.title}</h5>
        {more.desc && <p className="text-footnote leading-relaxed text-subtle">{more.desc}</p>}
      </div>
      <ul className="flex flex-col">
        {more.rows.map((r) => (
          <Row key={r.id} row={r} columns={columns} onPick={onPick} />
        ))}
      </ul>
    </section>
  )
}

function Row({
  row: r,
  columns,
  onPick,
}: {
  row: PickRow
  columns: PickColumn[]
  onPick: (column: string, ids: string[], on: boolean) => void
}) {
  return (
    <li data-pick-row={r.id} onContextMenu={r.onContextMenu} className="flex items-center">
      <div className="flex min-w-0 flex-1 items-start gap-2.5 py-2 pl-4 sm:pl-9">
        {/* 只给最小宽：中文两个字刚好一样宽、名字对齐；英文的标签长一点，撑开而不是压到名字上 */}
        {r.tag && <span className="min-w-9 shrink-0 text-center">{r.tag}</span>}
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className={cn('flex flex-wrap items-center gap-x-2 gap-y-0.5', r.muted && 'opacity-60')}>
            <span className={cn('min-w-0 text-body break-words', r.mono && 'font-mono')}>{r.title ?? r.name}</span>
            {r.extra}
          </span>
          {r.desc && (
            // 说明里可能是一整条地址：不断开的话会压到右边的勾选框上（窄屏）
            <span className={cn('text-footnote leading-relaxed break-words text-subtle', r.muted && 'opacity-60')}>
              {r.desc}
            </span>
          )}
          {r.reason && <span className="text-footnote leading-relaxed break-words text-subtle">{r.reason}</span>}
        </div>
        {r.action}
      </div>
      {columns.map((c) =>
        r.slots ? (
          <span key={c.id} className={cn(COL, 'flex flex-col items-center justify-center gap-0.5 py-2 text-center')}>
            {r.slots[c.id]}
          </span>
        ) : (
          <Cell key={c.id} name={r.name} column={c} cell={r.cells[c.id]} onPick={(on) => onPick(c.id, [r.id], on)} />
        ),
      )}
    </li>
  )
}

/** 一格：整格都能点，手机上不用瞄准那个小方块 */
function Cell({
  name,
  column,
  cell,
  onPick,
}: {
  name: string
  column: PickColumn
  cell: PickCell | undefined
  onPick: (on: boolean) => void
}) {
  return (
    <span className={cn(COL, 'flex self-stretch')}>
      {cell && (
        <Checkbox
          className="min-h-10 w-full items-center justify-center"
          checked={cell.state === 'all'}
          mixed={cell.state === 'some'}
          disabled={cell.disabled}
          title={cell.title}
          ariaLabel={`${name} · ${column.label}`}
          onChange={onPick}
        />
      )}
    </span>
  )
}
