import { useState } from 'react'
import { Loader2 } from 'lucide-react'
import { requestRuleText } from '@shared/allow-rules'
import { grantKindOf, rememberOn } from '@shared/grants/kinds'
import { t } from '@shared/i18n'
import type { TaskRequest } from '@shared/schema'
import { useData } from '@/lib/data'
import { local } from '@/lib/prefs'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'

/** 授权卡上点了哪一个：拒绝一次、拒绝并记住这一个询问、允许一次、允许并且本对话不再询问 */
export type GrantChoice = 'deny' | 'never' | 'once' | 'always'

/** 点的那个换成回答接口要的 */
export const grantReply = (c: GrantChoice) => ({
  allow: c === 'once' || c === 'always',
  always: c === 'always' || c === 'never',
})

/** 「本对话不再询问」勾没勾，按授权类型记在本机（设置 → 外观 →「记住的界面状态」能重置） */
const checkKey = (rule: string) => `grant-check:${grantKindOf(rule)}`
const readCheck = (rule: string) => local.get(checkKey(rule)) !== '0'

/**
 * 授权卡的按钮（用户 2026-12-17 选定方案 B：勾选框）：所有「要不要允许」的卡片都用这一组——CLI 权限请求、
 * 门禁放行、插件确认、启动工作流、子对话行上的快捷按钮一个样子，不另写按钮。
 * 按钮只有「拒绝 / 允许」；请求带了同一类的规则键（rule），并且设置 →「授权卡」里这一类开着，就多一个
 * 「本对话不再询问」勾选框（默认勾上，按类型记住上次的勾选），勾着点允许 = 以前的「本对话不再询问」。
 * 勾着点拒绝也算（用户 2026-12-23），但只记住这一个询问，不是整类都拒（shared/grants/ask-key.ts）。勾选框默认勾着，
 * 随手点「拒绝」不该在不知情时记下，所以勾着时按钮上直接写「拒绝并记住」，两边各管多大范围写在勾选框下面，不用悬停就看得到。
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
  req: Pick<TaskRequest, 'rule' | 'ruleLabel' | 'ask' | 'allowLabel' | 'denyLabel'>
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
  // 升级前弹的卡没有询问键：拒绝只管这一次，按钮照旧写「拒绝」
  const never = remember && checked && !!req.ask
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
          // 读屏名只读这一句，下面的说明在 title 里
          ariaLabel={t('本对话不再询问')}
          size={compact ? 'sm' : undefined}
          className={compact ? undefined : 'mr-auto'}
          // 说清楚允许和拒绝各管多大范围：允许按规则键算一类，拒绝只认这一个询问；记下的在「放行规则」里看，新对话重新问
          data-grant="remember"
          hint={
            compact
              ? undefined
              : !checked
                ? t('只管这一次，下次照常问你')
                : req.ask
                  ? t('允许：之后的{rule}都不再问；拒绝：只记住这一个，别的照常问', { rule: what })
                  : t('允许：之后的{rule}都不再问', { rule: what })
          }
          title={[
            // compact 用在父对话页的子对话行：规则记在子对话名下，父对话输入框上方的「放行规则」里没有
            compact
              ? t(
                  '勾着点「允许」：这个子对话里之后的{rule}都自动允许，不再弹卡（打开子对话，在它输入框上方的「放行规则」里能看、能撤销）',
                  { rule: what },
                )
              : t(
                  '勾着点「允许」：这个对话里之后的{rule}都自动允许，不再弹卡（输入框上方「放行规则」里能看、能撤销；新对话会重新问）',
                  { rule: what },
                ),
            req.ask &&
              t(
                '勾着点「拒绝并记住」：只有内容一样的询问之后直接按拒绝处理，别的照常问；你再提起时 Agent 能请你改主意',
              ),
          ]
            .filter(Boolean)
            .join('\n')}
        />
      )}
      <Button
        size="sm"
        variant="secondary"
        className={size}
        disabled={off}
        data-grant="deny"
        title={
          !never
            ? undefined
            : compact
              ? t('之后同一个询问直接按拒绝处理，不再弹卡；打开子对话，在它的「放行规则」里能改回来')
              : t('之后同一个询问直接按拒绝处理，不再弹卡；在「放行规则」里能改回来')
        }
        onClick={() => onPick(never ? 'never' : 'deny')}
      >
        {spin(busy === 'deny' || busy === 'never')}
        {req.denyLabel || (never ? t('拒绝并记住') : t('拒绝'))}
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
