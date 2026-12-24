/**
 * 一个按钮选「哪家 / 模型 / 思考强度 / 快速」（照 Codex 的选择器，用户 2026-12-18 选的 E3）：
 * 按钮上写「● 哪家 / 模型 强度 ⚡」；点开是一张卡片：左边闪电开关快速模式，中间是强度名和「哪家 / 模型 ›」，
 * 点它就在卡片里换成列表（左上角返回），右边回到默认，下面是强度滑条、各档名字写在下面；
 * 最下面一行小字是不常动的那一项（用哪个 Agent 跑），也是点开才换。
 * 只管怎么画、怎么换，取值和默认由调用方算（对话的在 tasks/ChatModelPicker.tsx）
 */
import { useState, type KeyboardEvent, type ReactNode } from 'react'
import { Check, ChevronDown, ChevronLeft, ChevronRight, RotateCcw, Zap } from 'lucide-react'
import { t } from '@shared/i18n'
import { cn } from '@/lib/utils'
import { Popover, PopoverContent, PopoverTrigger, menuItem } from '@/components/ui/menu'
import type { ChipOpt } from '@/components/ui/chip-select'

/** 卡片里能换的一项（模型、用哪个 Agent 跑）：点开是它的列表 */
export type RunPickerPart = {
  key: string
  /** 副标题和按钮上的写法 */
  label: string
  /** 写在它前面、和它一起换的（模型是哪家的）；bad：现在选的用不了，标红 */
  lead?: { label: string; dot?: string; bad?: boolean }
  /** 列表的标题（返回键旁边） */
  title: string
  /** 名字前的色块（Agent 用 CLI 的颜色） */
  dot?: string
  options?: (ChipOpt & { hint?: string; dot?: string })[]
  value?: string
  onChange?: (v: string) => void
  /** 选项多、要分组能搜的自己画；选好了调 done 回到主页面 */
  list?: (done: () => void) => ReactNode
  /** 列表下面的一句说明 */
  note?: string
  /** 和默认不一样：段前加小点（同 ChipSelect 的 changed，组件微调里能关） */
  changed?: boolean
}

export type RunPickerStep = { id: string; label: string }

export function RunPicker({
  parts,
  foot,
  extra,
  steps,
  step,
  onStep,
  fast,
  reset,
  aria,
  title,
}: {
  parts: RunPickerPart[]
  /** 卡片最下面那一行小字，点开换（用哪个 Agent 跑） */
  foot?: RunPickerPart
  /** 滑条下面要说明的（跑不起来、不会问用户） */
  extra?: ReactNode
  /** 强度的各档（从低到高）；不到两档时不画滑条 */
  steps: RunPickerStep[]
  step: string
  onStep: (id: string) => void
  /** 快速模式：available=false 时闪电变灰、悬停说明 reason */
  fast?: { on: boolean; available: boolean; reason?: string; note?: string; onToggle: () => void }
  /** 右上角「回到默认」：hint 写回去后是什么；不传时按钮变灰 */
  reset?: { label: string; onReset: () => void }
  aria: string
  /** 按钮的悬停说明 */
  title: string
}) {
  const [view, setView] = useState('')
  const open = [...parts, ...(foot ? [foot] : [])].find((p) => p.key === view)
  const cur = steps.find((s) => s.id === step)
  const fastOn = !!fast?.on && fast.available
  return (
    <Popover onOpenChange={() => setView('')}>
      <PopoverTrigger
        title={title}
        aria-label={aria}
        className="inline-flex h-8 min-w-0 cursor-pointer items-center gap-1.5 rounded-lg px-2 font-mono text-footnote text-subtle transition-colors hover:bg-sel hover:text-fg data-[state=open]:bg-sel"
      >
        {parts.map((p, i) => (
          <span key={p.key} className="flex min-w-0 items-center gap-1.5">
            {i > 0 && <span className="opacity-40">/</span>}
            <ChangedDot on={p.changed} />
            {p.lead && (
              <>
                {/* 换过的只留强调色那个点：两个点挨着看不出哪个是什么意思 */}
                {!p.changed && <Dot color={p.lead.dot} />}
                <span className={cn('max-w-[140px] truncate font-sans', p.lead.bad && 'text-danger')}>
                  {p.lead.label}
                </span>
                <span className="opacity-40">/</span>
              </>
            )}
            <Dot color={p.dot} />
            <span className={cn('truncate', i === 0 && !p.lead ? 'max-w-[140px] font-sans' : 'max-w-[200px]')}>
              {p.label}
            </span>
          </span>
        ))}
        {cur && steps.length > 1 && <span className="shrink-0 opacity-70">{cur.id}</span>}
        {fastOn && <Zap aria-label={t('快速')} className="h-3.5 w-3.5 shrink-0 text-accent" strokeWidth={2.2} />}
        <ChevronDown className="h-3 w-3 shrink-0 opacity-60" />
      </PopoverTrigger>
      <PopoverContent className="w-[340px] max-w-[calc(100vw-24px)] p-2.5" align="start">
        {open ? (
          <PartList part={open} back={() => setView('')} />
        ) : (
          <>
            <div className="flex items-center gap-2">
              <button
                type="button"
                aria-label={t('快速模式')}
                aria-pressed={fastOn}
                disabled={!fast?.available}
                title={
                  !fast
                    ? t('这个 Agent 没有快速模式')
                    : !fast.available
                      ? fast.reason
                      : [fastOn ? t('快速模式开着：点一下关掉') : t('打开快速模式'), fast.note]
                          .filter(Boolean)
                          .join('\n')
                }
                onClick={fast?.onToggle}
                className={cn(
                  'flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-lg text-subtle transition-colors hover:bg-hover hover:text-fg disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-transparent',
                  fastOn && 'bg-accent/12 text-accent hover:bg-accent/18 hover:text-accent',
                )}
              >
                <Zap className="h-4 w-4" strokeWidth={2.2} />
              </button>
              <div className="min-w-0 flex-1 text-center">
                <p className="truncate text-body font-semibold text-accent-text">
                  {[cur?.label ?? t('默认强度'), fastOn ? t('快速') : ''].filter(Boolean).join(' · ')}
                </p>
                <div className="mt-0.5 flex min-w-0 items-center justify-center gap-0.5 font-mono text-footnote text-subtle">
                  {parts.map((p) => (
                    <button
                      key={p.key}
                      type="button"
                      title={t('换{what}', { what: p.title })}
                      onClick={() => setView(p.key)}
                      className={cn(
                        'flex min-w-0 cursor-pointer items-center gap-1 rounded-md px-1 py-0.5 transition-colors hover:bg-hover hover:text-fg',
                        // Agent 名短，不让它先被截：放不下时截模型名
                        p.key === parts[0]?.key && parts.length > 1 && 'shrink-0',
                      )}
                    >
                      <ChangedDot on={p.changed} />
                      {p.lead && (
                        <>
                          {!p.changed && <Dot color={p.lead.dot} small />}
                          <span className={cn('shrink-0 font-sans', p.lead.bad && 'text-danger')}>{p.lead.label}</span>
                          <span className="opacity-40">/</span>
                        </>
                      )}
                      <Dot color={p.dot} small />
                      <span className={cn('truncate', p.key === parts[0]?.key && !p.lead && 'font-sans')}>
                        {p.label}
                      </span>
                      <ChevronRight className="h-3 w-3 shrink-0 opacity-70" />
                    </button>
                  ))}
                </div>
              </div>
              <button
                type="button"
                aria-label={t('回到默认')}
                title={reset?.label ?? t('已经是默认的了')}
                disabled={!reset}
                onClick={reset?.onReset}
                className="flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-lg text-subtle transition-colors hover:bg-hover hover:text-fg disabled:cursor-default disabled:opacity-40 disabled:hover:bg-transparent"
              >
                <RotateCcw className="h-4 w-4" />
              </button>
            </div>
            {steps.length > 1 && <StepSlider steps={steps} value={step} onChange={onStep} />}
            {extra && <div className="mt-2 flex flex-col gap-1 empty:hidden">{extra}</div>}
            {foot && (
              <button
                type="button"
                title={foot.title}
                onClick={() => setView(foot.key)}
                className="-mx-2.5 mt-2.5 -mb-2.5 flex w-[calc(100%+1.25rem)] cursor-pointer items-center gap-1.5 border-t border-line px-3.5 py-2 text-left text-caption text-subtle transition-colors hover:bg-hover hover:text-fg"
              >
                <ChangedDot on={foot.changed} />
                <Dot color={foot.dot} small />
                <span className="min-w-0 flex-1 truncate">{foot.label}</span>
                <ChevronRight className="h-3 w-3 shrink-0 opacity-70" />
              </button>
            )}
          </>
        )}
      </PopoverContent>
    </Popover>
  )
}

function Dot({ color, small }: { color?: string; small?: boolean }) {
  if (!color) return null
  return (
    <span className={cn('shrink-0 rounded-full', small ? 'h-1.5 w-1.5' : 'h-2 w-2')} style={{ background: color }} />
  )
}

/** 段前的「改过」小点：和 ChipSelect 同一个开关（设置 → 组件微调 → 输入框小下拉） */
function ChangedDot({ on }: { on?: boolean }) {
  if (!on) return null
  return (
    <span
      data-changed-dot=""
      aria-hidden
      className="h-1.5 w-1.5 shrink-0 rounded-full bg-accent [display:var(--c-chipSelect-changedDot,inline-block)]"
    />
  )
}

/** 卡片里换某一项（模型、用哪个 Agent 跑）的列表：选了回到主页面，接着调强度 */
function PartList({ part, back }: { part: RunPickerPart; back: () => void }) {
  const options = part.options ?? []
  return (
    <div>
      <button
        type="button"
        onClick={back}
        className="mb-1 flex cursor-pointer items-center gap-1 rounded-md px-1 py-1 text-footnote font-semibold text-fg transition-colors hover:bg-hover"
      >
        <ChevronLeft className="h-4 w-4" />
        {part.title}
      </button>
      {part.list?.(back)}
      <div className="max-h-72 overflow-y-auto empty:hidden">
        {options.map((o, i) => (
          <div key={o.value + i}>
            {o.group && o.group !== options[i - 1]?.group && (
              <p className="px-2.5 pt-2 pb-1 text-caption text-subtle">{o.group}</p>
            )}
            <button
              type="button"
              onClick={() => {
                part.onChange?.(o.value)
                back()
              }}
              className={cn(menuItem, 'gap-2 py-1.5', o.value === part.value && 'bg-sel')}
            >
              {o.dot && <span className="h-2 w-2 shrink-0 rounded-full" style={{ background: o.dot }} />}
              <span className={cn('min-w-0 flex-1 truncate text-footnote', !o.dot && 'font-mono')}>{o.label}</span>
              {o.hint && <span className="shrink-0 text-caption text-subtle">{o.hint}</span>}
              {o.value === part.value ? (
                <Check className="h-4 w-4 shrink-0 text-accent-text" />
              ) : (
                <span className="w-4 shrink-0" />
              )}
            </button>
          </div>
        ))}
      </div>
      {part.note && <p className="mt-1.5 border-t border-line px-1 pt-2 text-caption text-subtle">{part.note}</p>}
    </div>
  )
}

/** 强度滑条：整条可点，各档名字写在下面；左右方向键也能调 */
function StepSlider({
  steps,
  value,
  onChange,
}: {
  steps: RunPickerStep[]
  value: string
  onChange: (id: string) => void
}) {
  const i = Math.max(
    0,
    steps.findIndex((s) => s.id === value),
  )
  const last = steps.length - 1
  // 滑块中心的位置：两头留出半个滑块，滑块不出轨道
  const at = (k: number) => `calc(12px + (100% - 24px) * ${k / last})`
  const move = (e: KeyboardEvent) => {
    const d =
      e.key === 'ArrowRight' || e.key === 'ArrowUp' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowDown' ? -1 : 0
    if (!d) return
    e.preventDefault()
    const k = Math.min(last, Math.max(0, i + d))
    if (k !== i) onChange(steps[k].id)
  }
  return (
    <div className="mt-2.5">
      <div
        role="slider"
        tabIndex={0}
        aria-label={t('思考强度')}
        aria-valuemin={0}
        aria-valuemax={last}
        aria-valuenow={i}
        aria-valuetext={steps[i]?.label}
        onKeyDown={move}
        className="relative h-7 rounded-full bg-sel outline-none focus-visible:ring-2 focus-visible:ring-accent/40"
      >
        <div
          className="absolute inset-y-0 left-0 rounded-full bg-accent transition-[width] duration-(--dur-base) ease-(--ease-snap)"
          style={{ width: `calc(${at(i)} + 12px)` }}
        />
        {steps.map((s, k) => (
          <button
            key={s.id}
            type="button"
            tabIndex={-1}
            aria-label={s.label}
            title={s.label}
            onClick={() => onChange(s.id)}
            className="absolute inset-y-0 flex w-6 -translate-x-1/2 cursor-pointer items-center justify-center"
            style={{ left: at(k) }}
          >
            <span className={cn('h-1 w-1 rounded-full', k <= i ? 'bg-on-primary/70' : 'bg-subtle/60')} />
          </button>
        ))}
        <span
          aria-hidden
          className="pointer-events-none absolute top-0.5 h-6 w-6 -translate-x-1/2 rounded-full bg-white shadow-[0_1px_3px_rgb(0_0_0/0.25)] transition-[left] duration-(--dur-base) ease-(--ease-snap)"
          style={{ left: at(i) }}
        />
      </div>
      <div className="relative mt-1 h-4 font-mono text-caption text-subtle">
        {steps.map((s, k) => (
          <button
            key={s.id}
            type="button"
            tabIndex={-1}
            onClick={() => onChange(s.id)}
            className={cn(
              'absolute cursor-pointer whitespace-nowrap hover:text-fg',
              k === 0 ? 'left-0' : k === last ? 'right-0' : '-translate-x-1/2',
              k === i && 'font-semibold text-fg',
            )}
            style={k === 0 || k === last ? undefined : { left: at(k) }}
          >
            {s.id}
          </button>
        ))}
      </div>
    </div>
  )
}
