import { useEffect, useRef, useState } from 'react'
import { usageContract } from '@shared/api-contract/usage'
import { t } from '@shared/i18n'
import { formatMoney } from '@shared/pricing'
import type { Currency } from '@shared/spend/line'
import { convert } from '@shared/spend/money'
import { SpendSettings } from '@shared/spend/settings'
import { formatTokens } from '@shared/usage'
import { call } from '@/lib/api/call'
import { useResource } from '@/lib/api/use-resource'
import { useData } from '@/lib/data'
import { toast } from '@/lib/toast'
import { HelpTip } from '@/components/ui/help-tip'
import { Input } from '@/components/ui/input'
import { Progress } from '@/components/ui/progress'
import { Segmented } from '@/components/ui/segmented'
import { Group, Row } from '@/components/settings/parts'

/** 全局花费设置；设置还没读到时按默认 */
export const useSpendSettings = () => SpendSettings.parse(useData().settings?.spend)

/**
 * 用量页顶上一条：这一期走供应商花了多少、离全局上限还有多远。
 * 平时每一笔不推送（shared/live/changed.ts 的 spend），打开时取一次，刷新、改了上限时重取
 */
export function SpendNow({ tick }: { tick: number }) {
  const s = useSpendSettings()
  const { data, error } = useResource(() => call(usageContract.spend), {
    changed: 'spend',
    deps: [tick, s.cap, s.period, s.currency, s.usdCny],
  })
  const unknown = !!data && !data.spent && data.unpriced > 0
  return (
    <div className="flex flex-col gap-2 rounded-xl bg-sel/40 px-3.5 py-3" data-spend-now>
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
          <span className="flex items-center gap-1 self-center text-caption text-subtle">
            {s.period === 'day' ? t('今天走供应商花了') : t('这个月走供应商花了')}
            <HelpTip>
              {t(
                '只算走供应商（按量付费）的：对话、流程节点、起标题这类小活都算，删掉的对话也算。用账号登录跑的是订阅，不算也不拦。账从升级到这个版本那天开始记。',
              )}
            </HelpTip>
          </span>
          <span className="font-mono text-heading font-semibold tabular-nums">
            {unknown ? (
              <span className="font-sans font-normal text-subtle">{t('没有单价，算不出来')}</span>
            ) : data ? (
              formatMoney(data.spent, s.currency)
            ) : (
              '…'
            )}
          </span>
        </div>
        <span className="text-caption text-subtle">
          {s.cap > 0 ? t('全局上限 {cap}', { cap: formatMoney(s.cap, s.currency) }) : t('没设全局上限，可以在下面设')}
        </span>
      </div>
      {data?.on && (
        <Progress
          value={data.ratio * 100}
          tone={data.level === 'over' ? 'danger' : data.level === 'warn' ? 'warning' : 'accent'}
          label={t('全局上限用掉的比例')}
        />
      )}
      {data?.level === 'over' && (
        <p className="text-footnote text-danger">
          {t('到上限了，走供应商的都停下了，用账号的照跑。要接着跑，在下面「全局上限」里调高。')}
        </p>
      )}
      {!!data && data.unpriced > 0 && (
        <p className="text-caption text-subtle">
          {t('另有 {n} token 没有单价，没算进去，也拦不住。在「设置 → 模型」里给它们填单价。', {
            n: formatTokens(data.unpriced),
          })}
        </p>
      )}
      {error && <p className="text-footnote text-danger">{error.message}</p>}
    </div>
  )
}

/**
 * 填金额、汇率的小框：失焦或回车才存。边打边存的话，要填 100 会先存成 1，正在跑的对话当场就被停下。
 * 超出范围的不存，改回原来的
 */
function AmountInput({
  value,
  onCommit,
  label,
  min = 0,
  max,
  empty,
  before,
  after,
}: {
  value: number
  onCommit: (n: number) => void
  label: string
  min?: number
  max: number
  /** 0 表示不限时的占位字：0 显示成空框，清空存 0 */
  empty?: string
  before?: string
  after?: string
}) {
  const [draft, setDraft] = useState<string>()
  const shown = draft ?? (empty && !value ? '' : String(value))
  const commit = () => {
    if (draft === undefined) return
    setDraft(undefined)
    const n = draft.trim() ? Number(draft) : empty ? 0 : NaN
    if (n === value) return
    if (Number.isFinite(n) && n >= min && n <= max) onCommit(n)
    else toast.error(t('{label}要填 {min} 到 {max} 之间的数', { label, min, max: max.toLocaleString() }))
  }
  // 填完直接关掉设置时不会触发失焦：卸载前补存一次
  const last = useRef(commit)
  last.current = commit
  useEffect(() => () => last.current(), [])
  return (
    <div className="flex items-center justify-end gap-2 text-body text-subtle">
      {before}
      <Input
        inputMode="decimal"
        aria-label={label}
        className="w-28 text-right font-mono"
        value={shown}
        placeholder={empty}
        onChange={(e) => setDraft(e.target.value.replace(/[^\d.]/g, ''))}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') e.currentTarget.blur()
        }}
      />
      {after}
    </div>
  )
}

/** 「全局上限」一组：金额、多久清零、币种、汇率。自己保存 settings.spend，只提交改的这几项 */
export function SpendCapGroup() {
  const s = useSpendSettings()
  const { patchSettings } = useData()
  const save = async (patch: Partial<SpendSettings>) => {
    try {
      await patchSettings({ spend: patch })
    } catch (e) {
      toast.error((e as Error).message)
    }
  }
  /** 换币种时上限跟着折算：100 元直接变成 100 美元，等于悄悄放宽到 7 倍 */
  const changeCurrency = (currency: Currency) =>
    void save({ currency, cap: Math.round(convert(s.cap, s.currency, currency, s.usdCny) * 100) / 100 })
  return (
    <Group title={t('全局上限')}>
      <Row
        title={t('上限金额')}
        desc={t('走供应商花到这么多就停下，用账号的照跑')}
        hint={t(
          '用到 80% 提醒一次；到了上限，正在走供应商的对话、子任务和工作流都停下，之后再发消息也不跑，调高上限或到下一期才能接着做。没有单价的模型算不出钱，拦不住。留空是不限。',
        )}
      >
        <AmountInput
          label={t('上限金额')}
          value={s.cap}
          max={10_000_000}
          empty={t('不限')}
          after={s.currency === 'CNY' ? t('元') : t('美元')}
          onCommit={(cap) => void save({ cap })}
        />
      </Row>
      <Row title={t('多久清零')} desc={t('按本机时间，到下一期从 0 重新算')}>
        <Segmented
          label={t('多久清零')}
          value={s.period}
          onChange={(period) => void save({ period })}
          options={[
            { id: 'month', label: t('每月') },
            { id: 'day', label: t('每天') },
          ]}
        />
      </Row>
      <Row title={t('币种')} desc={t('上限和这一页的金额都用它；每一笔仍按原来的币种记')}>
        <Segmented
          label={t('币种')}
          value={s.currency}
          onChange={changeCurrency}
          options={[
            { id: 'CNY', label: t('人民币') },
            { id: 'USD', label: t('美元') },
          ]}
        />
      </Row>
      <Row title={t('汇率')} desc={t('按 1 美元 = {rate} 元折算，固定值，不联网取', { rate: s.usdCny })}>
        <AmountInput
          label={t('汇率')}
          value={s.usdCny}
          min={1}
          max={50}
          before={t('1 美元 =')}
          after={t('元')}
          onCommit={(usdCny) => void save({ usdCny })}
        />
      </Row>
    </Group>
  )
}
