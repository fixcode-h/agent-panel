/**
 * 输入框里的小下拉（从 ChatModelPicker 拆出来，「发给…」也用它）：按钮上只显示选中项，展开是分组的列表
 */
import type { ReactNode } from 'react'
import { Check, ChevronDown, RotateCcw } from 'lucide-react'
import { cn } from '@/lib/utils'
import { Popover, PopoverClose, PopoverContent, PopoverTrigger, menuItem } from '@/components/ui/menu'

export type ChipOpt = { value: string; label: string; group?: string }

/** 输入框里的小下拉：按钮上只显示选中项，展开是分组的列表 */
export function ChipSelect({
  value,
  options,
  onChange,
  title,
  className,
  dot,
  icon,
  plain,
  changed,
  reset,
  aria,
  face,
}: {
  value: string
  options: ChipOpt[]
  onChange: (v: string) => void
  title: string
  className?: string
  /** 选项前的色块（选 CLI 时用 CLI 的颜色） */
  dot?: (value: string) => string
  /** 按钮上选中项前的图标（思考强度用大脑） */
  icon?: (value: string) => ReactNode
  /** 选项是普通文字（对话标题），不用等宽字（模型名、强度用等宽） */
  plain?: boolean
  /**
   * 和默认（例如角色的设置）不一样：按钮前加一个强调色小点。设置 → 组件微调「改过的小点」能关（--c-chipSelect-changedDot）
   */
  changed?: boolean
  /** 列表最上面的「回到默认」一行（选它 = 选空值），hint 写回去后是什么 */
  reset?: { label: string; hint?: string }
  /** 读屏名；不传用 title */
  aria?: string
  /** 按钮上的写法（列表里照旧写全）：模型名去掉「provider/」前缀，输入框一行放得下 */
  face?: (label: string) => string
}) {
  const cur = options.find((o) => o.value === value) ?? options[0]
  // 按钮上不要「（默认）」后缀，太长；列表里还标着
  const full = (cur?.label ?? '').replace(/（默认）$| \(default\)$|（角色）$| \(role\)$/, '')
  const text = face ? face(full) : full
  return (
    <Popover>
      <PopoverTrigger
        title={text !== full ? `${title}：${full}` : title}
        aria-label={aria ?? title}
        className={cn(
          'inline-flex h-8 min-w-0 cursor-pointer items-center gap-1.5 rounded-lg px-2 text-footnote text-subtle transition-colors hover:bg-sel hover:text-fg data-[state=open]:bg-sel',
          !dot && !plain && 'font-mono',
          className,
        )}
      >
        {changed && (
          <span
            data-changed-dot=""
            aria-hidden
            className="-mr-0.5 h-1.5 w-1.5 shrink-0 rounded-full bg-accent [display:var(--c-chipSelect-changedDot,inline-block)]"
          />
        )}
        {dot && <span className="h-2 w-2 shrink-0 rounded-[2px]" style={{ background: dot(cur?.value ?? '') }} />}
        {icon?.(cur?.value ?? '')}
        <span className="truncate">{text}</span>
        <ChevronDown className="h-3 w-3 shrink-0 opacity-60" />
      </PopoverTrigger>
      {/* 列表按最长的选项自适应宽度，太长时才截断 */}
      <PopoverContent className="w-max max-w-[min(560px,calc(100vw-24px))] min-w-[220px]" align="start">
        {reset && (
          <>
            <PopoverClose className={cn(menuItem, 'gap-2 py-1.5')} onClick={() => onChange('')}>
              <RotateCcw className="h-3.5 w-3.5 shrink-0 text-muted" />
              <span className="min-w-0 flex-1 truncate text-footnote">{reset.label}</span>
              {reset.hint && <span className="shrink-0 font-mono text-caption text-subtle">{reset.hint}</span>}
            </PopoverClose>
            <div className="mx-1.5 my-1 h-px bg-line" />
          </>
        )}
        <div className="max-h-80 overflow-y-auto">
          {options.map((o, i) => (
            <div key={o.value + i}>
              {o.group && o.group !== options[i - 1]?.group && (
                <p className="px-2.5 pt-2 pb-1 text-caption text-subtle">{o.group}</p>
              )}
              {/* 行距和设置里的下拉框一样 */}
              <PopoverClose className={cn(menuItem, 'gap-2 py-1.5')} onClick={() => onChange(o.value)}>
                {dot && <span className="h-2 w-2 shrink-0 rounded-[2px]" style={{ background: dot(o.value) }} />}
                <span className={cn('min-w-0 flex-1 truncate text-footnote', !dot && !plain && 'font-mono')}>
                  {o.label}
                </span>
                {o.value === value && <Check className="h-4 w-4 shrink-0 text-accent-text" />}
              </PopoverClose>
            </div>
          ))}
        </div>
      </PopoverContent>
    </Popover>
  )
}
