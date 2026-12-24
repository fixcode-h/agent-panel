/**
 * 选「哪家的哪个模型」，全面板只有这一个（设计稿 4 期「供应商和 CLI 解绑」）：设置的三档、角色、备用顺序、对话设置都用它。
 * 按供应商分组、能搜；每项右边写由谁跑，执行命令前不会问用户的、装不上的、选不了的也写在那里。
 * 值的写法见 shared/providers/ref.ts；列什么由 lib/models/choices.ts 算，对话输入框的选择器也用同一份
 */
import { useContext, useRef, useState } from 'react'
import { ChevronDown, Loader2, Plus } from 'lucide-react'
import { t } from '@shared/i18n'
import { noAskText } from '@shared/providers/consent'
import { parseModelRef } from '@shared/providers/ref'
import { tierRows } from '@shared/providers/view'
import type { AgentRun } from '@shared/settings'
import { useData, useNav } from '@/lib/data'
import { runLabelIn } from '@/lib/model-name'
import { tierLabel, useModelOptions, useShownSettings } from '@/lib/models/choices'
import { issueOf, runIssue } from '@/lib/models/issue'
import { cn } from '@/lib/utils'
import { FieldSizeContext, fieldClass, fieldSizes, ghostTrigger, SelectLook, type FieldSize } from './input'
import { focusMovedAway, SelectSearchPanel } from './select-search'

export function ModelPicker({
  value,
  onChange,
  tiers,
  allowEmpty,
  accounts = true,
  cli = '',
  size: sizeProp,
  add = true,
  disabled,
  placeholder,
  className,
  'aria-label': ariaLabel,
}: {
  /** 写法：''、'@high'、'供应商::模型'、老的裸模型名 */
  value: string
  onChange: (ref: string) => void
  /** 最上面列三档 */
  tiers?: boolean
  /** 空值那一项的写法（「跟随角色」）；不给就不能选空 */
  allowEmpty?: string
  /** 列登录着账号的 Agent 的模型 */
  accounts?: boolean
  /** 只列这个 Agent 跑得了的 */
  cli?: string
  size?: FieldSize
  /** 最底下的「加供应商」；已经在设置的供应商页上就不用 */
  add?: boolean
  disabled?: boolean
  placeholder?: string
  className?: string
  'aria-label'?: string
}) {
  const [open, setOpen] = useState(false)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const ghost = useContext(SelectLook) === 'ghost'
  const ctxSize = useContext(FieldSizeContext)
  const size = sizeProp ?? ctxSize
  const { clis } = useData()
  const settings = useShownSettings()
  const { options, loading } = useModelOptions({ value, tiers, allowEmpty, accounts, cli, active: open })
  const text = useModelText()(value, cli)
  const bad = !!settings && !!value && runIssue({ cli, model: value }, settings, clis)?.tone === 'bad'
  const label = ariaLabel ?? t('模型')
  return (
    <SelectSearchPanel
      open={open}
      onOpenChange={setOpen}
      options={options}
      value={value}
      onPick={onChange}
      label={label}
      returnFocus={() => !focusMovedAway(triggerRef.current) && triggerRef.current?.focus()}
      footer={<ModelListFooter loading={loading} add={add} onLeave={() => setOpen(false)} />}
      anchor={
        <button
          ref={triggerRef}
          type="button"
          data-select-search-anchor=""
          data-searching={open ? '' : undefined}
          aria-haspopup="listbox"
          aria-expanded={open}
          aria-label={label}
          title={text}
          disabled={disabled}
          onClick={() => setOpen(!open)}
          className={cn(
            ghost
              ? [ghostTrigger, size !== 'md' && 'h-7 text-body']
              : [
                  fieldClass,
                  'flex items-center justify-between gap-2 data-[searching]:border-accent data-[searching]:ring-(length:--c-input-ring) data-[searching]:ring-accent-soft',
                  fieldSizes[size],
                ],
            'cursor-pointer text-left disabled:cursor-not-allowed disabled:opacity-60',
            className,
          )}
        >
          <span className={cn('min-w-0 truncate', !text && 'text-subtle', bad && 'text-danger')}>
            {text || (allowEmpty ?? placeholder ?? t('选一个模型'))}
          </span>
          <ChevronDown className="h-3.5 w-3.5 shrink-0 text-subtle" />
        </button>
      }
    />
  )
}

/** 选中的值写成一行：「高档 · DeepSeek · deepseek-v4-pro」「DeepSeek · deepseek-v4-pro」；空值返回空串 */
export function useModelText() {
  const settings = useShownSettings()
  const runLabel = (run: { cli: string; model: string; api?: string }) => runLabelIn(settings, run)
  return (value: string, cli = '') => {
    const ref = parseModelRef(value)
    if (ref.kind === 'default') return ''
    if (ref.kind === 'tier') {
      const row = settings && !cli ? tierRows(settings).find((r) => r.tier === ref.tier) : undefined
      const now = row && runLabel({ cli: row.cli, model: row.ref || row.model, api: row.ref ? undefined : '' })
      return [t('{tier}档', { tier: tierLabel(ref.tier) }), now].filter(Boolean).join(' · ')
    }
    return ref.kind === 'provider' ? runLabel({ cli, model: value }) : value
  }
}

/** 列表最下面：账号的模型还在读时说一声；「加供应商」去设置 */
export function ModelListFooter({ loading, add, onLeave }: { loading: boolean; add: boolean; onLeave: () => void }) {
  const { openSettings } = useNav()
  if (!loading && !add) return null
  return (
    <>
      {loading && (
        <p className="flex items-center gap-2 px-2.5 py-1.5 text-caption text-subtle">
          <Loader2 className="h-3 w-3 animate-spin" />
          {t('正在读账号能用的模型…')}
        </p>
      )}
      {add && (
        <button
          type="button"
          onClick={() => {
            onLeave()
            openSettings('models')
          }}
          className="flex w-full cursor-pointer items-center gap-2 rounded-(--c-menu-itemRadius) px-2.5 py-1.5 text-left text-body text-muted transition-colors hover:bg-hover hover:text-fg"
        >
          <Plus className="h-3.5 w-3.5 shrink-0" />
          {t('加供应商')}
        </button>
      )}
    </>
  )
}

/**
 * 选择器下面的一行：选不了、这台机器上跑不起来、执行命令前不会问用户。没有要说的就不占地方。
 * 列表里只写得下几个字，选中以后要把整句话写出来
 */
export function RunNote({
  cli = '',
  model = '',
  run,
  permission,
  className,
}: {
  cli?: string
  model?: string
  /** 对话里已经算好的那次运行（角色、临时改道都算进去了）：给了就不看 cli、model */
  run?: AgentRun
  /** 角色自己定的权限档：定了只读的换到没有确认环节的 Agent 也还是只读 */
  permission?: string
  className?: string
}) {
  const { clis } = useData()
  const settings = useShownSettings()
  const { openSettings } = useNav()
  if (!settings) return null
  const issue = run ? issueOf(run, settings, clis) : runIssue({ cli, model }, settings, clis)
  const text =
    issue?.text ?? noAskText(run ? { cli: run.cli, model: '', permission } : { cli, model, permission }, settings)
  if (!text) return null
  return (
    <p
      className={cn('text-caption leading-relaxed', issue?.tone === 'bad' ? 'text-danger' : 'text-warning', className)}
    >
      {text}
      {issue?.cli && (
        <button
          type="button"
          onClick={() => openSettings(`cli:${issue.cli}`)}
          className="ml-1.5 cursor-pointer font-medium text-accent-text hover:underline"
        >
          {t('去看看')}
        </button>
      )}
    </p>
  )
}
