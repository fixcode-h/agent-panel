import { useState } from 'react'
import type { ApiProtocol } from '@shared/accounts'
import { matchModel } from '@shared/models/catalog'
import { t } from '@shared/i18n'
import { pricingModel } from '@shared/pricing'
import type { Currency } from '@shared/spend/line'
import { api } from '@/lib/api'
import { toast } from '@/lib/toast'
import { refreshModelCatalog, useModelCatalog } from '@/lib/model-catalog'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Segmented } from '@/components/ui/segmented'

interface PriceDraft {
  input: string
  output: string
  cacheRead: string
  currency: Currency
}

/**
 * 模型的单价（每百万 token，设计报告 Agent P1-4）：填了就按它算，盖过 Agent 报的和面板带的官方价
 * （顺序见 shared/spend/price.ts）——中转、折扣价只有用户知道。按报价的币种填，不用自己换算。
 * 存进模型目录的补充记录，所有 CLI 共用
 */
export function ModelPriceField({
  model,
  protocol,
  readOnly,
}: {
  model: string
  protocol?: ApiProtocol
  readOnly?: boolean
}) {
  const catalog = useModelCatalog()
  const entry = model ? matchModel(model, { entries: catalog?.entries ?? [], protocol })?.entry : undefined
  const price = entry?.price
  const [draft, setDraft] = useState<PriceDraft | null>(null)
  const [busy, setBusy] = useState(false)
  if (!entry) return null
  /** 面板带着这个模型的官方价时，没填就按它算；币种也先按它的来 */
  const official = pricingModel(entry.id)
  const shown: PriceDraft = draft ?? {
    currency: price ? (price.currency ?? 'USD') : (official?.currency ?? 'USD'),
    input: price ? String(price.input) : '',
    output: price ? String(price.output) : '',
    cacheRead: price?.cacheRead ? String(price.cacheRead) : '',
  }
  const num = (s: string) => (s.trim() === '' ? NaN : Number(s))
  const valid = [shown.input, shown.output].every((s) => Number.isFinite(num(s)) && num(s) >= 0)
  const save = async (clear: boolean) => {
    setBusy(true)
    try {
      await api.setModelPrice(
        entry.vendor,
        entry.id,
        clear
          ? null
          : {
              input: num(shown.input),
              output: num(shown.output),
              cacheRead: Number.isFinite(num(shown.cacheRead)) ? num(shown.cacheRead) : 0,
              cacheWrite: price?.cacheWrite ?? 0,
              currency: shown.currency,
            },
      )
      await refreshModelCatalog()
      setDraft(null)
      toast.success(
        clear ? t('已清掉 {model} 的单价', { model: entry.id }) : t('已保存 {model} 的单价', { model: entry.id }),
      )
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  const field = (k: 'input' | 'output' | 'cacheRead', label: string) => (
    <label className="flex min-w-0 flex-col gap-1 text-caption text-subtle">
      {label}
      <Input
        inputMode="decimal"
        value={shown[k]}
        disabled={readOnly || busy}
        placeholder={k === 'cacheRead' ? t('不填按输入价') : '0'}
        onChange={(e) => setDraft({ ...shown, [k]: e.target.value })}
        className="h-7 font-mono text-footnote"
      />
    </label>
  )
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-caption text-subtle">
        {t('单价（每百万 token）')}
        <Segmented
          size="sm"
          label={t('单价的币种')}
          value={shown.currency}
          onChange={(currency) => !readOnly && !busy && setDraft({ ...shown, currency })}
          options={[
            { id: 'CNY', label: t('人民币'), disabled: readOnly || busy },
            { id: 'USD', label: t('美元'), disabled: readOnly || busy },
          ]}
        />
      </div>
      <p className="text-caption leading-relaxed text-subtle">
        {official
          ? t('不填按面板带的官方价算（{date} 抓取）；经中转、有折扣的在这里填实际的单价。', { date: official.priceAt })
          : t(
              '填了就按它算。不填的话，Claude 模型用 Claude Code 报的费用，别的算不出来，费用上限和全局上限也拦不住它。',
            )}
      </p>
      <div className="grid grid-cols-3 gap-2">
        {field('input', t('输入'))}
        {field('output', t('输出'))}
        {field('cacheRead', t('缓存命中'))}
      </div>
      {!readOnly && (draft || price) && (
        <div className="flex justify-end gap-1.5">
          {price && !draft && (
            <Button
              size="sm"
              variant="ghost"
              className="h-6 px-1.5 text-caption"
              disabled={busy}
              onClick={() => void save(true)}
            >
              {t('清掉单价')}
            </Button>
          )}
          {draft && (
            <Button
              size="sm"
              className="h-6 px-2 text-caption"
              disabled={busy || !valid}
              onClick={() => void save(false)}
            >
              {t('保存单价')}
            </Button>
          )}
        </div>
      )}
    </div>
  )
}
