import { useState } from 'react'
import { Loader2 } from 'lucide-react'
import { requestRuleText } from '@shared/allow-rules'
import { grantKindOf, rememberOn } from '@shared/grants/kinds'
import { t } from '@shared/i18n'
import { useData } from '@/lib/data'
import { local } from '@/lib/prefs'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'

/** 授权卡上点了哪一个：拒绝、允许一次、允许并且本对话不再询问 */
export type GrantChoice = 'deny' | 'once' | 'always'

/** 「本对话不再询问」勾没勾，按授权类型记在本机（设置 → 外观 →「记住的界面状态」能重置） */
const checkKey = (rule: string) => `grant-check:${grantKindOf(rule)}`
const readCheck = (rule: string) => local.get(checkKey(rule)) !== '0'

/**
 * 授权卡的按钮（用户 2026-12-17 选定方案 B：勾选框）：所有「要不要允许」的卡片都用这一组——CLI 权限请求、
 * 门禁放行、插件确认、启动工作流、子对话行上的快捷按钮一个样子，不另写按钮。
 * 按钮只有「拒绝 / 允许」；请求带了同一类的规则键（rule），并且设置 →「授权卡」里这一类开着，就多一个
 * 「本对话不再询问」勾选框（默认勾上，按类型记住上次的勾选），勾着点允许 = 以前的「本对话不再询问」。
 * 只给本对话这一档，不给本项目、全局（用户 2026-12-17：不需要本项目不再询问）。
 * 同一类怎么算、给不给，都在 shared/grants/kinds.ts 的注册表里
 */
export function GrantActions({
  req,
  busy,
  onPick,
  disabled,
  compact,
  className,
}: {
  req: { rule?: string; ruleLabel?: string; allowLabel?: string; denyLabel?: string }
  /** 正在提交的那一个（转圈，其余按钮禁用）；空串表示没在提交 */
  busy: GrantChoice | ''
  onPick: (c: GrantChoice) => void
  /** 别处在提交（子对话栏的另一行）：按钮都不能点，但不转圈 */
  disabled?: boolean
  /** 子对话行上那种小号按钮 */
  compact?: boolean
  className?: string
}) {
  const { settings } = useData()
  const remember = rememberOn(req.rule, settings?.grantRemember)
  const [checked, setChecked] = useState(() => (req.rule ? readCheck(req.rule) : true))
  const size = compact ? 'h-6 px-2 text-xs' : ''
  const allowing = busy === 'once' || busy === 'always'
  const spin = (on: boolean) => on && <Loader2 className={cn('animate-spin', compact ? 'h-3 w-3' : 'h-3.5 w-3.5')} />
  const what = remember ? requestRuleText(req) : ''
  const off = !!busy || !!disabled
  const toggle = (v: boolean) => {
    setChecked(v)
    if (req.rule) local.set(checkKey(req.rule), v ? '1' : '0')
  }
  return (
    <div className={cn('flex flex-wrap items-center justify-end gap-2', compact && 'gap-1.5', className)}>
      {remember && (
        <Checkbox
          checked={checked}
          onChange={toggle}
          disabled={off}
          label={t('本对话不再询问')}
          size={compact ? 'sm' : undefined}
          className={compact ? undefined : 'mr-auto'}
          // 说清楚勾着点允许会放行哪些（同一类按规则键算），对话里会留一行记录，新对话重新问
          data-grant="remember"
          title={t('勾着点「允许」：这个对话里之后的{rule}都自动允许，不再弹卡（对话里会留一行记录；新对话会重新问）', {
            rule: what,
          })}
        />
      )}
      <Button
        size="sm"
        variant="secondary"
        className={size}
        disabled={off}
        data-grant="deny"
        onClick={() => onPick('deny')}
      >
        {spin(busy === 'deny')}
        {req.denyLabel || t('拒绝')}
      </Button>
      <Button
        size="sm"
        className={size}
        disabled={off}
        data-grant="allow"
        onClick={() => onPick(remember && checked ? 'always' : 'once')}
      >
        {spin(allowing)}
        {req.allowLabel || t('允许')}
      </Button>
    </div>
  )
}
