import type { MouseEvent } from 'react'
import { ArrowDown, ArrowUp, Download } from 'lucide-react'
import { t } from '@shared/i18n'
import { formatBytes } from '@shared/memory'
import type { PanFile } from '@shared/tools/baidu-pan/schema'
import { coveredBy, isPicked, keyOf } from '@shared/tools/baidu-pan/select'
import type { PanSort, PanSortKey } from '@shared/tools/baidu-pan/view'
import { cn } from '@/lib/utils'
import { Checkbox } from '@/components/ui/checkbox'
import { FileTypeIcon, fileKind, fileKindLabel } from '@/components/ui/file-type-icon'
import { IconButton } from '@/components/ui/icon-button'
import { fileTime, sortLabel } from './pan-text'

export interface PanFileActions {
  picked: PanFile[]
  busy: boolean
  onToggle: (f: PanFile, on: boolean) => void
  /** 进文件夹 */
  onOpen: (f: PanFile) => void
  /** 不用勾选，马上下这一个 */
  onDownload: (f: PanFile) => void
}

/** 一项的公共部分：勾没勾、是不是随上级文件夹一起选上、点空白处等于勾选 */
function useItem(f: PanFile, a: PanFileActions) {
  const over = coveredBy(a.picked, f)
  const on = isPicked(a.picked, f)
  return {
    on,
    box: (
      <Checkbox
        checked={on}
        disabled={!!over}
        onChange={(v) => a.onToggle(f, v)}
        ariaLabel={t('选 {name}', { name: f.name })}
        title={over ? t('已经随「{name}」一起选上', { name: over.name }) : undefined}
      />
    ),
    /** 点行里的按钮、文件夹名不算勾选 */
    onClick: (e: MouseEvent) => {
      if (!over && !(e.target as Element).closest('button')) a.onToggle(f, !on)
    },
    onDoubleClick: (e: MouseEvent) => {
      if (f.isDir && !(e.target as Element).closest('button')) a.onOpen(f)
    },
    download: (
      <IconButton
        icon={Download}
        size="sm"
        reveal="hover"
        label={t('下载 {name}', { name: f.name })}
        disabled={a.busy}
        onClick={() => a.onDownload(f)}
      />
    ),
  }
}

/** 列宽：窄的时候只留名字和大小，宽了再加类型和修改时间（分享里百度不给时间，就不留空列） */
const cols = (time: boolean) =>
  cn(
    'grid items-center gap-x-3 px-4 grid-cols-[18px_minmax(0,1fr)_28px_84px]',
    time
      ? '@2xl:grid-cols-[18px_minmax(0,1fr)_28px_150px_96px] @4xl:grid-cols-[18px_minmax(0,1fr)_28px_150px_110px_96px]'
      : '@2xl:grid-cols-[18px_minmax(0,1fr)_28px_110px_96px]',
  )

/** 列表视图：表头吸顶、点表头排序，点一行就是勾选，双击或点名字进文件夹 */
export function PanFileTable({
  items,
  actions,
  all,
  canAll,
  onAll,
  sort,
  onSort,
}: {
  items: PanFile[]
  actions: PanFileActions
  all: boolean
  canAll: boolean
  onAll: () => void
  sort: PanSort
  onSort: (k: PanSortKey) => void
}) {
  const time = items.some((f) => f.mtime)
  const head = (k: PanSortKey, className?: string) => {
    const Arrow = sort.desc ? ArrowDown : ArrowUp
    return (
      <button
        type="button"
        onClick={() => onSort(k)}
        aria-label={t('按{by}排序', { by: sortLabel(k) })}
        className={cn('flex cursor-pointer items-center gap-1 hover:text-fg', className)}
      >
        {sortLabel(k)}
        {sort.key === k && <Arrow className="h-3 w-3" />}
      </button>
    )
  }
  return (
    <div className="flex flex-col pb-2">
      <div className={cn(cols(time), 'frost sticky top-0 z-10 h-9 border-b text-caption text-subtle')}>
        <Checkbox
          checked={all}
          disabled={!canAll}
          onChange={onAll}
          ariaLabel={t('全选这一层')}
          title={t('全选这一层')}
        />
        {head('name', 'col-span-2')}
        {time && head('mtime', 'hidden @2xl:flex')}
        <span className={cn('hidden', time ? '@4xl:block' : '@2xl:block')}>{t('类型')}</span>
        {head('size', 'justify-end')}
      </div>
      <ul className="flex flex-col">
        {items.map((f) => (
          <Row key={keyOf(f)} f={f} a={actions} time={time} />
        ))}
      </ul>
    </div>
  )
}

function Row({ f, a, time }: { f: PanFile; a: PanFileActions; time: boolean }) {
  const it = useItem(f, a)
  return (
    <li
      data-pan-file={f.name}
      onClick={it.onClick}
      onDoubleClick={it.onDoubleClick}
      className={cn(
        cols(time),
        'group h-12 cursor-default border-b border-line/60 text-caption text-muted select-none',
        it.on ? 'bg-accent-soft' : 'hover:bg-hover',
      )}
    >
      {it.box}
      <span className="flex min-w-0 items-center gap-3">
        <FileTypeIcon name={f.name} isDir={f.isDir} className="h-7 w-7" />
        <Name f={f} a={a} className="truncate text-body text-fg" />
      </span>
      {it.download}
      {time && <span className="hidden truncate tabular-nums @2xl:block">{fileTime(f)}</span>}
      <span className={cn('hidden truncate', time ? '@4xl:block' : '@2xl:block')}>
        {fileKindLabel(fileKind(f.name, f.isDir))}
      </span>
      <span className="text-right tabular-nums">{f.isDir ? '–' : formatBytes(f.size)}</span>
    </li>
  )
}

/** 文件夹的名字能点进去；文件只是名字 */
function Name({ f, a, className }: { f: PanFile; a: PanFileActions; className: string }) {
  if (!f.isDir)
    return (
      <span className={className} title={f.name}>
        {f.name}
      </span>
    )
  return (
    <button
      type="button"
      className={cn(className, 'max-w-full cursor-pointer text-left hover:text-accent-text hover:underline')}
      title={t('打开 {name}', { name: f.name })}
      onClick={() => a.onOpen(f)}
    >
      {f.name}
    </button>
  )
}

const GRID = 'grid grid-cols-[repeat(auto-fill,minmax(136px,1fr))] gap-2 px-4 py-2'

/** 大图标视图 */
export function PanFileGrid({ items, actions }: { items: PanFile[]; actions: PanFileActions }) {
  return (
    <ul className={GRID}>
      {items.map((f) => (
        <Tile key={keyOf(f)} f={f} a={actions} />
      ))}
    </ul>
  )
}

function Tile({ f, a }: { f: PanFile; a: PanFileActions }) {
  const it = useItem(f, a)
  return (
    <li
      data-pan-file={f.name}
      onClick={it.onClick}
      onDoubleClick={it.onDoubleClick}
      className={cn(
        'group relative flex min-w-0 cursor-default flex-col items-center gap-2 rounded-xl px-2 pt-7 pb-3 select-none',
        it.on ? 'bg-accent-soft' : 'hover:bg-hover',
      )}
    >
      {/* 没勾的时候平时不显示勾选框，鼠标移上来或键盘走到才出现 */}
      <span
        className={cn('absolute top-2 left-2', !it.on && 'opacity-0 group-hover:opacity-100 focus-within:opacity-100')}
      >
        {it.box}
      </span>
      <span className="absolute top-1 right-1">{it.download}</span>
      <FileTypeIcon name={f.name} isDir={f.isDir} className="h-16 w-16" />
      <span className="flex w-full min-w-0 flex-col items-center gap-0.5 text-center">
        <Name f={f} a={a} className="line-clamp-2 text-footnote break-all text-fg" />
        <span className="text-caption text-subtle tabular-nums">{f.isDir ? t('文件夹') : formatBytes(f.size)}</span>
      </span>
    </li>
  )
}

/** 骨架各行名字的长短：错开一点才像真的列表 */
const WIDTHS = ['w-44', 'w-64', 'w-36', 'w-56', 'w-72', 'w-40', 'w-52', 'w-60', 'w-48', 'w-32']

/** 读列表时的骨架；still 是不闪的，给连接引导当背景 */
export function PanFileSkeleton({ view, still }: { view: 'list' | 'grid'; still?: boolean }) {
  const bar = cn('rounded-sm bg-active', !still && 'animate-pulse')
  if (view === 'grid')
    return (
      <div className={GRID} aria-hidden data-pan-skeleton>
        {WIDTHS.map((w) => (
          <div key={w} className="flex flex-col items-center gap-3 px-2 pt-7 pb-3">
            <span className={cn(bar, 'h-14 w-14 rounded-lg')} />
            <span className={cn(bar, 'h-3 w-20')} />
          </div>
        ))}
      </div>
    )
  return (
    <div className="flex flex-col pt-9" aria-hidden data-pan-skeleton>
      {(still ? [...WIDTHS, ...WIDTHS] : WIDTHS).map((w, i) => (
        <div key={i} className={cn(cols(false), 'h-12 border-b border-line/60')}>
          <span className={cn(bar, 'h-[18px] w-[18px]')} />
          <span className="flex items-center gap-3">
            <span className={cn(bar, 'h-7 w-7 rounded-md')} />
            <span className={cn(bar, 'h-3 max-w-[60%]', w)} />
          </span>
          <span />
          <span className={cn(bar, 'hidden h-3 w-12 @2xl:block')} />
          <span className={cn(bar, 'ml-auto h-3 w-14')} />
        </div>
      ))}
    </div>
  )
}
