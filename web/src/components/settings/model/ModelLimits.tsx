import { useEffect, useState } from 'react'
import { Loader2, RotateCcw, Sparkles, TriangleAlert } from 'lucide-react'
import type { ApiProtocol } from '@shared/accounts'
import { t } from '@shared/i18n'
import { fmtTokens, MIN_AGENT_CONTEXT, parseTokens } from '@shared/models/limits'
import { useData } from '@/lib/data'
import { lookupModel, refreshModelCatalog } from '@/lib/model-catalog'
import { toast } from '@/lib/toast'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { IconButton } from '@/components/ui/icon-button'
import { Input } from '@/components/ui/input'

/** 三档的上下文、最大输出怎么填：全局三档（TierGroup）和各个 Agent 自己的三档（CliSection）共用 */

/**
 * 上下文窗口 / 最大输出的输入框：0 是自动，输入框里用灰色显示按模型估出来的值；手填「1M」「200K」「128000」都认，
 * 改过的旁边有恢复默认的按钮。CLI 不接受的项只读（disabled 时只显示估出来的值）
 */
export function TokenField({
  label,
  value,
  auto,
  onChange,
  disabled,
  readOnly,
  title,
}: {
  label: string
  value: number
  auto?: number
  onChange: (v: number) => void
  disabled?: boolean
  readOnly?: boolean
  title?: string
}) {
  const [text, setText] = useState(value ? fmtTokens(value) : '')
  useEffect(() => setText(value ? fmtTokens(value) : ''), [value])
  const autoText = auto ? fmtTokens(auto) : ''
  const commit = () => {
    if (!text.trim()) return onChange(0)
    const n = parseTokens(text)
    if (n) onChange(n)
    else setText(value ? fmtTokens(value) : '')
  }
  return (
    <label className="flex min-w-0 items-center gap-2 text-xs text-subtle" title={title}>
      <span className="shrink-0">{label}</span>
      {readOnly ? (
        <span className="truncate font-mono text-body text-fg">{value ? fmtTokens(value) : autoText || '—'}</span>
      ) : (
        <span className="relative min-w-0 flex-1">
          <Input
            aria-label={label}
            className="h-8 pr-8 font-mono text-body"
            value={disabled ? '' : text}
            placeholder={autoText}
            disabled={disabled}
            onChange={(e) => setText(e.target.value)}
            onBlur={commit}
            onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
          />
          {!!value && !disabled && (
            <IconButton
              icon={RotateCcw}
              label={t('恢复自动')}
              onClick={() => onChange(0)}
              className="absolute top-1/2 right-1.5 -translate-y-1/2"
            />
          )}
        </span>
      )}
    </label>
  )
}

/** 上下文太小的提醒，收起时也要看得到：上限太小时 CLI 压缩完马上又满，对话直接失败（实测 80K 时出现） */
export function SmallContext({ context }: { context: number }) {
  if (!context || context >= MIN_AGENT_CONTEXT) return null
  return (
    <p className="flex items-start gap-1.5 text-caption leading-relaxed text-warning">
      <TriangleAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" />
      <span>
        {t(
          '上下文低于 {min}：Agent 模式光系统提示词和工具定义就约 44K，一次读几个大文件就可能刚压缩完又满（压缩抖动），这一轮会失败。',
          { min: fmtTokens(MIN_AGENT_CONTEXT) },
        )}
      </span>
    </p>
  )
}

/** 模型目录里没有的：说明按多少估算，能让 AI 去查一次补进目录。关了「AI 补全模型信息」就不显示 */
export function UnknownModel({
  model,
  limits,
  protocol,
  className,
}: {
  model: string
  limits: { context: number; maxOutput: number }
  protocol?: ApiProtocol
  className?: string
}) {
  const aiLookup = useData().settings?.modelCatalog.aiLookup ?? true
  const [looking, setLooking] = useState(false)
  if (!aiLookup) return null
  const lookup = async () => {
    setLooking(true)
    try {
      const job = await lookupModel(model, protocol)
      if (job.status !== 'done') throw new Error(job.error || t('补全失败'))
      await refreshModelCatalog()
      toast.success(t('已补全 {model} 的模型信息', { model }))
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setLooking(false)
    }
  }
  return (
    <div className={cn('flex flex-wrap items-center gap-2 text-caption text-subtle', className)}>
      <span>
        {t('模型配置里没有 {model}，按 {context} / {maxOutput} 估算', {
          model,
          context: fmtTokens(limits.context),
          maxOutput: fmtTokens(limits.maxOutput),
        })}
      </span>
      <Button
        variant="ghost"
        size="sm"
        className="h-6 px-1.5 text-caption"
        disabled={looking}
        onClick={() => void lookup()}
      >
        {looking ? <Loader2 className="h-3 w-3 animate-spin" /> : <Sparkles className="h-3 w-3" />}
        {looking ? t('查询中…') : t('AI 补全')}
      </Button>
    </div>
  )
}
