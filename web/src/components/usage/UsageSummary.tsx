import { t } from '@shared/i18n'
import { formatMoney, tierCost, type PricingModel } from '@shared/pricing'
import { costText } from '@shared/spend/bucket'
import { convert } from '@shared/spend/money'
import { formatTokens, type TokenTotals, type UsageTotal } from '@shared/usage'
import { HelpTip } from '@/components/ui/help-tip'
import { num, type RowCost } from './UsageTable'

/** 汇总区的一个指标 */
function Stat({ label, value }: { label: string; value: number }) {
  return (
    <div className="min-w-0">
      <div className="text-caption whitespace-nowrap text-subtle">{label}</div>
      <div className="truncate font-mono text-body tabular-nums" title={num(value)}>
        {formatTokens(value)}
      </div>
    </div>
  )
}

const tokensOf = (x: TokenTotals) => x.inputTokens + x.outputTokens

/** 汇总：费用放最显眼的位置，下面写它是怎么来的；其他指标一格一个，一屏内看全 */
export function UsageSummary({
  total,
  money: { cost, notes },
  model,
  usdCny,
  taskLabel,
}: {
  total: UsageTotal
  money: RowCost
  /** 老记录按哪个模型估 */
  model: PricingModel | undefined
  usdCny: number
  taskLabel: string
}) {
  const { peak, offPeak } = total.old
  const tier = (id: 'peak' | 'offPeak') =>
    formatMoney(
      convert(tierCost(total.old[id], model, id) ?? 0, model?.currency ?? 'CNY', cost.currency, usdCny),
      cost.currency,
    )
  return (
    <div className="rounded-xl bg-sel/40 px-3.5 py-3">
      <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3">
        <div className="min-w-[160px] max-w-[420px]">
          <div className="flex items-center gap-1 text-caption text-subtle">
            {t('费用')}
            <HelpTip>
              {t(
                '每次请求当时就算好记下来，换了供应商也不会重算。单价先用你在「设置 → 模型」里填的，再用 Agent 自己报的（只信 Claude 模型和账号登录），再用面板带的官方价（DeepSeek 分高峰、空闲）；都没有的算不出来，单独列出 token。用账号登录跑的是订阅，金额是折算的，不是真的扣钱。',
              )}
            </HelpTip>
          </div>
          <div className="mt-0.5 font-mono text-title leading-tight font-semibold tabular-nums">
            {cost.amount === null ? (
              <span className="font-sans text-heading font-normal text-subtle">{costText(cost)}</span>
            ) : (
              costText(cost)
            )}
          </div>
          {total.turns > 0 && (
            <div className="mt-0.5 text-caption text-subtle">{t('共 {n} 轮', { n: num(total.turns) })}</div>
          )}
          {/* 折算、估算、没算进去的都写出来，不藏在悬停里：金额不等于账单，用户要一眼看出差在哪 */}
          {notes.map((x) => (
            <div key={x} className="mt-0.5 text-caption leading-relaxed text-subtle">
              {x}
            </div>
          ))}
          {/* 老记录按峰谷拆开估；分时段定价的模型才有 */}
          {cost.guess > 0 && model?.offPeakPrices && (
            <div
              className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-caption text-subtle"
              data-usage-tiers
            >
              <span title={t('高峰时段：北京时间周一至周五 9:00-12:00、14:00-18:00')}>
                {t('高峰 {tokens} · {cost}', { tokens: formatTokens(tokensOf(peak)), cost: tier('peak') })}
              </span>
              <span title={t('空闲时段：其余时间，含周末和法定节假日')}>
                {t('空闲 {tokens} · {cost}', { tokens: formatTokens(tokensOf(offPeak)), cost: tier('offPeak') })}
              </span>
            </div>
          )}
        </div>
        <div className="grid flex-1 basis-[420px] grid-cols-3 gap-x-6 gap-y-2 sm:grid-cols-[repeat(6,auto)]">
          <Stat label={t('输入')} value={total.inputTokens} />
          <Stat label={t('输出')} value={total.outputTokens} />
          <Stat label={t('缓存命中')} value={total.cacheReadTokens} />
          <Stat label={t('缓存写入')} value={total.cacheWriteTokens} />
          <Stat label={taskLabel} value={total.tasks} />
          <Stat label={t('轮数')} value={total.turns} />
        </div>
      </div>
    </div>
  )
}
