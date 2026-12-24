/**
 * 「全能」配了弱一点的模型时提示一句（设计稿 4 期）：全能是父对话自己从头做到尾，没有分工、没有评审，
 * 靠的是模型本身够强；弱一点的模型用「协调」更稳。只提示，不拦、不改用户的选择
 */
import { t } from '../i18n.ts'
import type { ModelTier } from '../clis.ts'
import { parentModeOf } from './index.ts'

/**
 * model 是实际要用的模型在目录里查到的（apiModelInfo / modelLimitsFor 的结果）。
 * 目录里没有的不提示：不知道强不强就别乱说
 */
export function parentModelHint(
  role: { parentMode?: string } | undefined,
  model: { tier: ModelTier; matched: boolean; label: string },
): string {
  if (!model.matched || model.tier === 'high' || parentModeOf(role).wants !== 'high') return ''
  return t(
    '「全能」要一个强模型从头做到尾，{model} 弱一些，长任务容易做偏；建议改用「协调」：由它拆开分给子对话做，做完有评审',
    {
      model: model.label,
    },
  )
}
