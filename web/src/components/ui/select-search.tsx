import { useEffect, useId, useMemo, useRef, useState, type MouseEvent, type ReactNode } from 'react'
import * as P from '@radix-ui/react-popover'
import { Check } from 'lucide-react'
import { cn } from '@/lib/utils'
import { t } from '@shared/i18n'
import { MenuSearch } from './menu-search'
import { textHit } from '@shared/text-match/index'

/** 下拉列表的一项：Radix 版和带搜索的版本共用，两种列表看起来一样 */
export const listItem =
  'relative flex w-full cursor-pointer select-none items-center gap-2 rounded-(--c-menu-itemRadius) py-1 pr-8 pl-2.5 text-left text-body leading-5 ' +
  'outline-none data-[highlighted]:bg-hover data-[state=checked]:text-fg data-[disabled]:pointer-events-none data-[disabled]:opacity-50'

export type SelectOption = {
  value: string
  label: string
  group?: string
  short?: string
  /** 右边的小字和它的颜色：由谁跑、有什么问题（只有带搜索的列表显示） */
  note?: string
  tone?: 'warn' | 'bad'
  /** 悬停说明 */
  title?: string
}

/**
 * 在下拉列表的一项（或组名）上右键：列表先关上再回调，调用方在鼠标处弹自己的菜单（UE 目标下拉右键关闭编辑器）。
 * 列表开着时 Radix 会挡住页面别处的点击，不先关上弹出来的菜单点不动。组名上右键传这一组的第一项
 */
export type OptionContextMenu = (option: SelectOption, e: MouseEvent) => void

/**
 * 选项多到几项以上时打开下拉带搜索框：读设置 → 组件 → 下拉菜单的「搜索框」（--c-menu-search，0 是不显示）。
 * 只在打开的那一下读一次 CSS 变量，不在每次渲染时读：页面上几十个下拉框，渲染时读会反复强制算样式
 */
export function wantSearch(count: number, force?: boolean): boolean {
  if (force !== undefined) return force
  const min = parseInt(getComputedStyle(document.documentElement).getPropertyValue('--c-menu-search'), 10)
  return min > 0 && count >= min
}

/**
 * 下拉列表关上时焦点要不要还给下拉框：选项的回调里已经打开了别的弹窗（例如「＋ 新建文件夹…」弹出输入框，
 * 输入框已经自动聚焦）时不还，否则焦点被抢回下拉框，打的字进不了输入框。
 * 判断看焦点是不是落进了另一个弹窗：正常关上时焦点在 body 上，或者被下拉框所在弹窗的焦点陷阱收回到这个弹窗
 */
export function focusMovedAway(trigger: Element | null): boolean {
  const a = document.activeElement
  if (!a || a === document.body || a.closest('[data-radix-popper-content-wrapper]')) return false
  const dialog = a.closest('[role="dialog"],[role="alertdialog"]')
  return !!dialog && dialog !== trigger?.closest('[role="dialog"],[role="alertdialog"]')
}

/** 搜索命中：显示的文字、短说法、值和组名都算（日志分类这类值和显示一样的，组名能把一整组筛出来）；空格忽略 */
/** 搜索：空格分开的几个词都要命中，字母词也认拼音首字母（和其他列表搜索同一套，shared/text-match） */
export function filterOptions(options: SelectOption[], q: string): SelectOption[] {
  if (!q.trim()) return options
  return options.filter((o) => textHit([o.label, o.short, o.value, o.group, o.note], q))
}

/**
 * 带搜索的下拉列表：和 Radix Select 的列表同一套样式（listItem、--c-menu-*），顶上多一个搜索框。
 * Radix Select 的列表里放不了输入框（它会抢走焦点、把打的字当成跳到某项），所以选项多时换成 Popover 自己画列表。
 * 键盘：上下键移动、回车选中、Esc 关掉；打开时高亮当前选中的那项
 */
export function SelectSearchPanel({
  open,
  onOpenChange,
  anchor,
  options,
  value,
  onPick,
  label,
  returnFocus,
  onOptionContextMenu,
  footer,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** 下拉框本身（触发按钮），列表贴着它弹出 */
  anchor: ReactNode
  options: SelectOption[]
  value: string
  onPick: (v: string) => void
  /** 读屏名：列表和搜索框都用它 */
  label?: string
  /** 关上后焦点回到下拉框（没有 Popover.Trigger，Radix 不知道该还给谁） */
  returnFocus: () => void
  onOptionContextMenu?: OptionContextMenu
  /** 列表下面固定的一行（「加供应商」），不跟着列表滚 */
  footer?: ReactNode
}) {
  return (
    <P.Root open={open} onOpenChange={onOpenChange}>
      <P.Anchor asChild>{anchor}</P.Anchor>
      <P.Portal>
        <P.Content
          align="start"
          sideOffset={6}
          collisionPadding={8}
          onCloseAutoFocus={(e) => {
            e.preventDefault()
            returnFocus()
          }}
          // 点下拉框本身由它自己开关，不当成「点到外面」，否则会先关上再被它重新打开
          onInteractOutside={(e) => {
            if ((e.target as HTMLElement).closest?.('[data-select-search-anchor]')) e.preventDefault()
          }}
          className={cn(
            'z-50 flex max-h-[min(400px,var(--radix-popover-content-available-height))] min-w-[var(--radix-popover-trigger-width)] max-w-[min(420px,calc(100vw-2rem))] flex-col',
            'overflow-hidden rounded-(--c-menu-radius) border-(length:--c-menu-border) border-pop-edge bg-(--c-menu-bg) p-0.5 shadow-pop anim-pop',
          )}
        >
          <SelectSearchList
            options={options}
            value={value}
            onPick={(v) => {
              onPick(v)
              onOpenChange(false)
            }}
            label={label}
            footer={footer}
            onOptionContextMenu={
              onOptionContextMenu &&
              ((o, e) => {
                onOpenChange(false)
                onOptionContextMenu(o, e)
              })
            }
          />
        </P.Content>
      </P.Portal>
    </P.Root>
  )
}

/** 列表本身（搜索框 + 分组的选项）：下拉框的浮层用它，已经开着的卡片里换一项（ui/run-picker.tsx）也用它。挂上时从空搜索、当前选中项开始 */
export function SelectSearchList({
  options,
  value,
  onPick,
  label,
  onOptionContextMenu,
  footer,
}: {
  options: SelectOption[]
  value: string
  onPick: (v: string) => void
  label?: string
  onOptionContextMenu?: OptionContextMenu
  footer?: ReactNode
}) {
  const [q, setQ] = useState('')
  const [hi, setHi] = useState(() =>
    Math.max(
      0,
      options.findIndex((o) => o.value === value),
    ),
  )
  const listRef = useRef<HTMLDivElement>(null)
  const listId = useId()
  const list = useMemo(() => filterOptions(options, q), [options, q])

  // 高亮项滚进可见范围（键盘移动、打开时当前项在很下面）
  useEffect(() => {
    listRef.current?.querySelector('[data-highlighted]')?.scrollIntoView({ block: 'nearest' })
  }, [hi, list])

  const move = (d: number) => setHi((h) => (list.length ? (h + d + list.length) % list.length : 0))
  const menu = (o: SelectOption) =>
    onOptionContextMenu &&
    ((e: MouseEvent) => {
      e.preventDefault()
      onOptionContextMenu(o, e)
    })

  return (
    <>
      <MenuSearch
        value={q}
        onChange={(v) => {
          setQ(v)
          setHi(0)
        }}
        placeholder={t('搜索')}
        aria-label={label ? t('搜索{label}', { label }) : t('搜索')}
        aria-controls={listId}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            e.preventDefault()
            move(e.key === 'ArrowDown' ? 1 : -1)
          } else if (e.key === 'Enter') {
            e.preventDefault()
            if (list[hi]) onPick(list[hi].value)
          }
        }}
        className="m-0.5 mb-1"
      />
      <div
        ref={listRef}
        id={listId}
        role="listbox"
        aria-label={label}
        className="min-h-0 flex-1 overflow-y-auto overscroll-contain"
      >
        {list.map((o, i) => [
          o.group && o.group !== list[i - 1]?.group && (
            <div
              key={`g:${o.group}`}
              onContextMenu={menu(o)}
              className={cn('px-2.5 pt-1.5 pb-1 text-caption text-subtle', i > 0 && 'mt-1 border-t border-line pt-2')}
            >
              {o.group}
            </div>
          ),
          <button
            key={o.value}
            type="button"
            role="option"
            aria-selected={o.value === value}
            data-highlighted={i === hi ? '' : undefined}
            data-state={o.value === value ? 'checked' : undefined}
            tabIndex={-1}
            title={o.title}
            onMouseMove={() => i !== hi && setHi(i)}
            onClick={() => onPick(o.value)}
            onContextMenu={menu(o)}
            className={listItem}
          >
            <span className="min-w-0 truncate">{o.short ?? o.label}</span>
            {o.note && (
              <span
                className={cn(
                  'ml-auto max-w-[55%] shrink-0 truncate pl-3 text-caption',
                  o.tone === 'bad' ? 'text-danger' : o.tone === 'warn' ? 'text-warning' : 'text-subtle',
                )}
              >
                {o.note}
              </span>
            )}
            {o.value === value && <Check className="absolute right-2.5 h-3.5 w-3.5 text-accent-text" />}
          </button>,
        ])}
        {!list.length && <div className="px-2.5 py-2 text-body text-subtle">{t('没有匹配的选项')}</div>}
      </div>
      {footer && <div className="mt-0.5 shrink-0 border-t border-line pt-0.5">{footer}</div>}
    </>
  )
}
