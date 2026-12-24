import {
  createContext,
  forwardRef,
  useContext,
  useRef,
  useState,
  type InputHTMLAttributes,
  type MouseEvent,
  type TextareaHTMLAttributes,
} from 'react'
import * as S from '@radix-ui/react-select'
import * as P from '@radix-ui/react-popover'
import { Check, ChevronDown, ChevronUp } from 'lucide-react'
import { cn } from '@/lib/utils'
import { t } from '@shared/i18n'
import { HelpTip } from './help-tip'
import {
  focusMovedAway,
  listItem,
  SelectSearchPanel,
  wantSearch,
  type OptionContextMenu,
  type SelectOption,
} from './select-search'

export { listItem }

export const fieldClass =
  'w-full rounded-(--c-input-radius) border-(length:--c-input-border) border-line-strong bg-(--c-input-bg) px-3 text-sm text-fg placeholder:text-subtle ' +
  'outline-none transition-[border-color,box-shadow] focus:border-focus focus:shadow-[0_0_var(--c-input-ring)_calc(var(--c-input-ring)/6)_var(--focus-soft)]'

/**
 * 输入框高度档：md 表单里的常规高度；sm 工具条、筛选行、表格单元格里的紧凑框（和 sm 按钮同高）；
 * xs 属性面板（设计页的 Details、动画时间轴）一行一个属性的小框，和 icon-sm 按钮同高
 */
export const fieldSizes = {
  xs: 'h-7 rounded-[min(6px,var(--c-input-radius))] px-1.5 text-footnote',
  sm: 'h-8 px-2.5 text-body',
  md: 'h-9',
}
export type FieldSize = keyof typeof fieldSizes

/**
 * 一整片表单的默认高度档：角色页、技能页这类紧凑的详情页用 Provider 整片切成 sm，
 * 不用每个 Input / Select 各传一遍 size；单个控件传了 size 仍以它为准
 */
export const FieldSizeContext = createContext<FieldSize>('md')

export const Input = forwardRef<
  HTMLInputElement,
  // 原生的 size（按字符数定宽）没人用，名字让给高度档
  Omit<InputHTMLAttributes<HTMLInputElement>, 'size'> & { size?: FieldSize }
>(({ className, size, ...props }, ref) => {
  const ctx = useContext(FieldSizeContext)
  return <input ref={ref} className={cn(fieldClass, fieldSizes[size ?? ctx], className)} {...props} />
})
Input.displayName = 'Input'

export const Textarea = forwardRef<HTMLTextAreaElement, TextareaHTMLAttributes<HTMLTextAreaElement>>(
  ({ className, ...props }, ref) => (
    <textarea ref={ref} className={cn(fieldClass, 'resize-y py-2.5 leading-relaxed', className)} {...props} />
  ),
)
Textarea.displayName = 'Textarea'

/**
 * 下拉框的样子：field 是带框的输入框样式；ghost 是照 Claude 设置页的「右对齐文字 + 箭头」，不带框，
 * 悬停才出底色。设置行（settings/parts 的 Row）用 Provider 整片切成 ghost，不用每个调用处传
 */
export const SelectLook = createContext<'field' | 'ghost'>('field')

/** 设置行里右对齐的下拉（SelectLook 是 ghost 时）；自己画触发按钮的选择器（model-picker）也用它 */
export const ghostTrigger =
  'ml-auto flex h-8 w-fit max-w-full items-center justify-end gap-1.5 rounded-lg px-2 text-sm text-muted outline-none ' +
  'transition-colors hover:bg-hover hover:text-fg focus-visible:ring-[3px] focus-visible:ring-focus-soft data-[state=open]:bg-active data-[state=open]:text-fg data-[searching]:bg-active data-[searching]:text-fg'

const EMPTY = '__empty__'
const enc = (v: string) => (v === '' ? EMPTY : v)
const dec = (v: string) => (v === EMPTY ? '' : v)

const listPanel =
  'z-50 max-h-[min(360px,var(--radix-select-content-available-height))] min-w-[var(--radix-select-trigger-width)] ' +
  'overflow-hidden rounded-(--c-menu-radius) border-(length:--c-menu-border) border-pop-edge bg-(--c-menu-bg) shadow-pop anim-pop'
/**
 * 下拉框：样式和输入框一致，弹出的列表也跟随主题（不用系统原生列表）。
 * 选项多（设置 → 组件 → 下拉菜单的「搜索框」，默认 10 项起）时打开带搜索框的列表，打字就能筛
 */
export function Select({
  options,
  search,
  className,
  value,
  onChange,
  disabled,
  id,
  title,
  placeholder,
  'aria-label': ariaLabel,
  size: sizeProp,
  onOptionContextMenu,
}: {
  /** sm：紧凑的下拉框，和 Input size="sm"、sm 按钮同高；xs：属性面板里的小号；不传时和原来一样 */
  size?: FieldSize
  /** 没选时显示的提示 */
  placeholder?: string
  /** 带 group 的选项按组显示；short：列表里显示的短说法（组名已经说了的部分省掉），选中后框里仍显示 label */
  options: SelectOption[]
  value: string
  onChange: (e: { target: { value: string } }) => void
  className?: string
  disabled?: boolean
  id?: string
  /** 悬停提示 */
  title?: string
  'aria-label'?: string
  /** 强制带 / 不带搜索框；不传时按选项个数和设置决定 */
  search?: boolean
  /** 选项（或组名）上右键：列表先关上再回调，见 OptionContextMenu */
  onOptionContextMenu?: OptionContextMenu
}) {
  const [searching, setSearching] = useState(false)
  const [radixOpen, setRadixOpen] = useState(false)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const groups = [...new Set(options.map((o) => o.group ?? ''))]
  const current = options.find((o) => o.value === value)
  const ghost = useContext(SelectLook) === 'ghost'
  const menu = (o: SelectOption | undefined) =>
    onOptionContextMenu && o
      ? (e: MouseEvent) => {
          e.preventDefault()
          setRadixOpen(false)
          onOptionContextMenu(o, e)
        }
      : undefined
  const ctxSize = useContext(FieldSizeContext)
  const size = sizeProp ?? ctxSize
  const trigger = (
    <S.Trigger
      ref={triggerRef}
      data-select-search-anchor=""
      data-searching={searching ? '' : undefined}
      id={id}
      title={title}
      aria-label={ariaLabel}
      className={cn(
        ghost
          ? [ghostTrigger, size !== 'md' && 'h-7 text-body']
          : [
              fieldClass,
              'flex h-9 items-center justify-between gap-2 data-[state=open]:border-accent data-[state=open]:ring-(length:--c-input-ring) data-[state=open]:ring-accent-soft',
              'data-[searching]:border-accent data-[searching]:ring-(length:--c-input-ring) data-[searching]:ring-accent-soft',
              size !== 'md' && fieldSizes[size],
            ],
        'cursor-pointer text-left disabled:cursor-not-allowed disabled:opacity-60',
        className,
      )}
    >
      <span className={cn('min-w-0 truncate', !current && 'text-subtle')}>
        {current?.label ?? (value || placeholder)}
      </span>
      <S.Icon>
        <ChevronDown className="h-3.5 w-3.5 shrink-0 text-subtle" />
      </S.Icon>
    </S.Trigger>
  )
  return (
    <S.Root
      value={enc(value)}
      onValueChange={(v) => onChange({ target: { value: dec(v) } })}
      disabled={disabled}
      open={radixOpen}
      onOpenChange={(o) => {
        // 选项多时不开 Radix 的列表，换成带搜索框的；再点一下下拉框就关上
        if (o && (searching || wantSearch(options.length, search))) setSearching(!searching)
        else setRadixOpen(o)
      }}
    >
      <SelectSearchPanel
        open={searching}
        onOpenChange={setSearching}
        anchor={trigger}
        options={options}
        value={value}
        onPick={(v) => onChange({ target: { value: v } })}
        label={ariaLabel ?? title}
        returnFocus={() => !focusMovedAway(triggerRef.current) && triggerRef.current?.focus()}
        onOptionContextMenu={onOptionContextMenu}
      />
      <S.Portal>
        <S.Content
          position="popper"
          sideOffset={6}
          className={listPanel}
          // 选项回调里打开了别的弹窗时，不把焦点抢回下拉框（见 focusMovedAway）
          onCloseAutoFocus={(e) => focusMovedAway(triggerRef.current) && e.preventDefault()}
        >
          <S.ScrollUpButton className="grid h-5 place-items-center text-subtle">
            <ChevronUp className="h-3.5 w-3.5" />
          </S.ScrollUpButton>
          <S.Viewport className="p-0.5">
            {groups.map((g, i) => (
              <S.Group key={g || '_'}>
                {g && (
                  <>
                    {i > 0 && <S.Separator className="mx-1 my-1 h-px bg-line" />}
                    <S.Label
                      onContextMenu={menu(options.find((o) => (o.group ?? '') === g))}
                      className="px-2.5 pt-1.5 pb-1 text-caption text-subtle"
                    >
                      {g}
                    </S.Label>
                  </>
                )}
                {options
                  .filter((o) => (o.group ?? '') === g)
                  .map((o) => (
                    <S.Item key={o.value} value={enc(o.value)} onContextMenu={menu(o)} className={listItem}>
                      <S.ItemText>{o.short ?? o.label}</S.ItemText>
                      <S.ItemIndicator className="absolute right-2.5">
                        <Check className="h-3.5 w-3.5 text-accent-text" />
                      </S.ItemIndicator>
                    </S.Item>
                  ))}
              </S.Group>
            ))}
          </S.Viewport>
          <S.ScrollDownButton className="grid h-5 place-items-center text-subtle">
            <ChevronDown className="h-3.5 w-3.5" />
          </S.ScrollDownButton>
        </S.Content>
      </S.Portal>
    </S.Root>
  )
}

/** 可以自由填写、也能从建议里选的输入框（替代原生 datalist） */
export function ComboInput({
  value,
  onChange,
  onPick,
  suggestions,
  className,
  size = 'md',
  ...props
}: Omit<InputHTMLAttributes<HTMLInputElement>, 'onChange' | 'value' | 'size'> & {
  value: string
  /** 高度档，同 Input；默认 md（表格单元格里用 sm） */
  size?: FieldSize
  onChange: (v: string) => void
  /** 从建议里选中时另外回调：和手动输入区分开（例如选了厂家顺便填好地址） */
  onPick?: (v: string) => void
  /** 带 group 的建议按组显示 */
  suggestions: { value: string; label?: string; group?: string }[]
}) {
  const [open, setOpen] = useState(false)
  const [typed, setTyped] = useState(false)
  const [hi, setHi] = useState(-1)
  const q = value.trim().toLowerCase()
  const list =
    typed && q
      ? suggestions.filter((s) => s.value.toLowerCase().includes(q) || s.label?.toLowerCase().includes(q))
      : suggestions
  const pick = (v: string) => {
    onChange(v)
    onPick?.(v)
    setOpen(false)
  }
  return (
    <P.Root open={open && list.length > 0} onOpenChange={setOpen}>
      <P.Anchor asChild>
        <div className="relative">
          <input
            {...props}
            value={value}
            role="combobox"
            aria-expanded={open}
            autoComplete="off"
            className={cn(fieldClass, fieldSizes[size], 'pr-8', className)}
            onFocus={() => {
              setTyped(false)
              setOpen(true)
            }}
            onClick={() => setOpen(true)}
            onChange={(e) => {
              onChange(e.target.value)
              setTyped(true)
              setHi(-1)
              setOpen(true)
            }}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                e.preventDefault()
                setOpen(true)
                const d = e.key === 'ArrowDown' ? 1 : -1
                setHi((h) => (h + d + list.length) % Math.max(1, list.length))
              } else if (e.key === 'Enter' && open && list[hi]) {
                e.preventDefault()
                pick(list[hi].value)
              } else if (e.key === 'Escape') setOpen(false)
            }}
          />
          <button
            type="button"
            tabIndex={-1}
            aria-label={t('展开建议')}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => {
              setTyped(false)
              setOpen((o) => !o)
            }}
            className="absolute inset-y-0 right-0 grid w-8 cursor-pointer place-items-center text-subtle hover:text-fg"
          >
            <ChevronDown className="h-3.5 w-3.5" />
          </button>
        </div>
      </P.Anchor>
      <P.Portal>
        <P.Content
          align="start"
          sideOffset={6}
          onOpenAutoFocus={(e) => e.preventDefault()}
          onInteractOutside={(e) => {
            if ((e.target as HTMLElement).closest?.('[role=combobox]')) e.preventDefault()
          }}
          className="z-50 max-h-[min(320px,var(--radix-popover-content-available-height))] w-[var(--radix-popover-trigger-width)] overflow-y-auto rounded-(--c-menu-radius) border-(length:--c-menu-border) border-pop-edge bg-(--c-menu-bg) p-1 shadow-pop anim-pop"
        >
          <div role="listbox">
            {list.map((s, i) => [
              s.group && s.group !== list[i - 1]?.group && (
                <div
                  key={`g:${s.group}`}
                  className={cn('px-2.5 pt-1.5 pb-1 text-caption text-subtle', i > 0 && 'mt-1 border-t pt-2')}
                >
                  {s.group}
                </div>
              ),
              <button
                key={s.value}
                type="button"
                role="option"
                aria-selected={s.value === value}
                data-highlighted={i === hi ? '' : undefined}
                onMouseDown={(e) => e.preventDefault()}
                onMouseEnter={() => setHi(i)}
                onClick={() => pick(s.value)}
                className={listItem}
              >
                <span className="flex min-w-0 flex-col">
                  <span className="truncate font-mono text-footnote">{s.value}</span>
                  {s.label && s.label !== s.value && (
                    <span className="truncate text-caption text-subtle">{s.label}</span>
                  )}
                </span>
                {s.value === value && <Check className="absolute right-2.5 h-3.5 w-3.5 text-accent-text" />}
              </button>,
            ])}
          </div>
        </P.Content>
      </P.Portal>
    </P.Root>
  )
}

/** 控件自己的点击：label 不会再去激活别的控件，放过 */
const FIELD_INTERACTIVE =
  'button,input,select,textarea,a[href],[role=button],[role=checkbox],[role=switch],[role=combobox],[contenteditable=true]'

/**
 * Field 外层是 <label>：浏览器会把 label 里任何空白处、说明文字上的点击转给它里面第一个可交互元素。
 * 一个 Field 里放了好几个控件时（例如 GM 关联表格的「辅助描述列」：每个 chip 带删除按钮、后面一个下拉），
 * 点控件旁边的空白就等于点了第一个 chip 的删除按钮，刚加的列被删掉（用户 2026-11-24）。
 * 所以只有点标题文字才转给控件：输入框、复选框照浏览器默认（聚焦、切换），只有一个按钮类控件时照旧点它，
 * 有好几个控件时按钮只聚焦不点；点空白和说明文字什么都不做。弹出层（Portal）里的点击经 React 冒泡上来，不在 label 的 DOM 里，不管。
 */
function guardLabelClick(e: React.MouseEvent<HTMLLabelElement>) {
  const label = e.currentTarget
  const target = e.target as Element
  if (e.defaultPrevented || !label.contains(target)) return
  const hit = target.closest(FIELD_INTERACTIVE)
  if (hit && label.contains(hit)) return
  const control = label.control
  if (target.closest('[data-field-caption]') && control) {
    // 只有一个控件时照旧（点标题打开下拉、切开关）；有好几个时第一个不一定是主控件（可能是删除按钮），只聚焦
    const several =
      label.querySelectorAll(FIELD_INTERACTIVE).length >
      1 + (label.querySelector('[data-field-caption] button') ? 1 : 0)
    if (control instanceof HTMLButtonElement && several) {
      e.preventDefault()
      control.focus()
    }
    return
  }
  e.preventDefault()
}

export function Field({
  label,
  hint,
  tip,
  error,
  children,
  className,
}: {
  label: string
  hint?: React.ReactNode
  /** 复杂项的说明：标签后面一个问号，鼠标移上去才显示，不占一行 */
  tip?: React.ReactNode
  error?: string
  children: React.ReactNode
  className?: string
}) {
  return (
    <label className={cn('flex min-w-0 flex-col gap-1.5', className)} onClick={guardLabelClick}>
      <span data-field-caption="" className="flex items-center gap-1 text-xs text-muted">
        {label}
        {tip && <HelpTip>{tip}</HelpTip>}
      </span>
      {children}
      {error ? (
        <span className="text-xs text-danger">{error}</span>
      ) : hint ? (
        <span className="text-xs text-subtle">{hint}</span>
      ) : null}
    </label>
  )
}

/** 表单分组：标题 + 内容，组之间用细线隔开 */
export function FormSection({
  title,
  aside,
  children,
}: {
  title: string
  aside?: React.ReactNode
  children: React.ReactNode
}) {
  return (
    <section className="flex flex-col gap-4 border-t pt-7 first:border-t-0 first:pt-0">
      <div className="flex items-center gap-2">
        <h3 className="text-body font-semibold">{title}</h3>
        {aside && <div className="ml-auto">{aside}</div>}
      </div>
      {children}
    </section>
  )
}
