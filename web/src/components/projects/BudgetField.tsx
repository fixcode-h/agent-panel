import { t } from '@shared/i18n'
import type { ProjectInput } from '@shared/schema'
import { useModelName } from '@/lib/model-name'
import { Field, Input } from '@/components/ui/input'
import { useChatRun } from '@/components/tasks/ChatModelPicker'
import { useCostKnown } from '@/components/tasks/ConvBudgetChip'

type Budget = NonNullable<ProjectInput['budget']>

/**
 * 项目设置「用量上限」：每个顶层对话连同名下子对话合起来的 token / 费用上限（见 shared/budget.ts）。
 * token 按百万填：上限一般是几百万到几千万，填整数 token 数位太多容易少打一个零
 */
export function BudgetField({ value, onChange }: { value: ProjectInput['budget']; onChange: (v: Budget) => void }) {
  const cur: Budget = value ?? { tokens: 0, costUsd: 0 }
  const num = (s: string) => Math.max(0, Number(s) || 0)
  // 项目不绑定某个模型：按新建对话默认会用的那个提醒，换了别的模型跑时对话里还会再说一次（shared/budget.ts 的 unpricedNote）
  const { run } = useChatRun({ cli: '', model: '', effort: '' })
  const known = useCostKnown(run.cli, run.model)
  const name = useModelName()(run.model, run.cli)
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <Field
        label={t('token 上限（百万）')}
        tip={t(
          '每个顶层对话连同名下全部子对话合起来算（输入 + 输出）。用到 80% 时在对话里提醒一次，用满时停下整个对话；之后你再发消息会接着跑一轮。0 或留空表示不限。',
        )}
      >
        <Input
          type="number"
          min={0}
          step={0.1}
          value={cur.tokens ? +(cur.tokens / 1e6).toFixed(2) : ''}
          placeholder={t('不限')}
          aria-label={t('token 上限（百万）')}
          onChange={(e) => onChange({ ...cur, tokens: Math.round(num(e.target.value) * 1e6) })}
        />
      </Field>
      <Field
        label={t('费用上限（美元）')}
        tip={t(
          '按 Agent 报的费用累计；Codex、Command Code 不报费用，用 DeepSeek 这类别家模型时报的也不准，这两种在「设置 · Agent」的模型里填了单价才按 token 折算，没填的不计入。0 或留空表示不限。',
        )}
      >
        <Input
          type="number"
          min={0}
          step={0.5}
          value={cur.costUsd || ''}
          placeholder={t('不限')}
          aria-label={t('费用上限（美元）')}
          onChange={(e) => onChange({ ...cur, costUsd: num(e.target.value) })}
        />
        {cur.costUsd > 0 && !known && (
          <p className="mt-1.5 text-xs leading-relaxed text-warning" data-no-cost>
            {t(
              '默认用的 {model} 没有单价，费用上限对它不生效。在「设置 · Agent」的模型里填单价，或者改设 token 上限。',
              { model: name },
            )}
          </p>
        )}
      </Field>
    </div>
  )
}
