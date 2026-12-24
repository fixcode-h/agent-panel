import { useState } from 'react'
import { CircleCheck } from 'lucide-react'
import type { ApiConfig } from '@shared/accounts'
import { t } from '@shared/i18n'
import { modelRef, type RefTier } from '@shared/providers/ref'
import { pickTier, REF_TIERS, tiersOn } from '@shared/providers/tiers'
import { TierSetting } from '@shared/settings-schema'
import { tierLabel } from '@/lib/models/choices'
import { useModelCatalog } from '@/lib/model-catalog'
import { Button } from '@/components/ui/button'
import { ModelPicker, RunNote, useModelText } from '@/components/ui/model-picker'
import { suggestFor } from './provider-ops'
import type { ModelForm } from './model-form'

/**
 * 加完供应商的确认：按模型目录预选好三档，用户看一眼、改一改就能用。
 * 还没启用全局三档时默认换上；已经在用别家的，默认不动，点了才换——加一家备用的不该把正在用的换掉
 */
export function ConfirmTiers({
  a,
  found,
  form,
  onDone,
}: {
  a: ApiConfig
  found: number
  form: ModelForm
  onDone: () => void
}) {
  const entries = useModelCatalog()?.entries
  const on = tiersOn(form.tiers)
  const [change, setChange] = useState(!on)
  const [mine, setMine] = useState<Record<RefTier, string>>()
  const suggested = suggestFor(a, entries)
  const picks: Record<RefTier, string> = mine ?? {
    high: modelRef(a.id, suggested.high),
    medium: modelRef(a.id, suggested.medium),
    low: modelRef(a.id, suggested.low),
  }
  const table = { high: blank(picks.high), medium: blank(picks.medium), low: blank(picks.low) }
  const text = useModelText()
  const save = () => {
    form.setTiers((prev) => ({ ...prev, ...table }))
    onDone()
  }
  return (
    <div className="flex flex-col gap-4" data-confirm-tiers>
      <p className="flex items-center gap-2 text-body font-medium">
        <CircleCheck className="h-4 w-4 shrink-0 text-success" />
        {found ? t('{name} 连上了，读到 {n} 个模型', { name: a.name, n: found }) : t('{name} 加好了', { name: a.name })}
      </p>
      {change ? (
        <>
          <p className="text-body text-subtle">{t('按模型目录给三档各选了一个，不合适就改：')}</p>
          <div className="flex flex-col gap-2.5">
            {REF_TIERS.map((tier) => {
              const from = picks[tier] ? undefined : pickTier(table, tier)?.from
              return (
                <div key={tier} className="flex flex-col gap-1 sm:flex-row sm:items-start sm:gap-3">
                  <span className="w-12 shrink-0 text-body text-muted sm:pt-1.5">
                    {t('{tier}档', { tier: tierLabel(tier) })}
                  </span>
                  <div className="flex min-w-0 flex-1 flex-col gap-1">
                    <ModelPicker
                      size="sm"
                      add={false}
                      aria-label={t('{tier}档用的模型', { tier: tierLabel(tier) })}
                      value={picks[tier]}
                      allowEmpty={
                        from
                          ? t('没有{tier}档，用{from}档的补', { tier: tierLabel(tier), from: tierLabel(from) })
                          : t('先空着')
                      }
                      onChange={(v) => setMine({ ...picks, [tier]: v })}
                    />
                    {picks[tier] && <RunNote model={picks[tier]} />}
                  </div>
                </div>
              )
            })}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" disabled={!tiersOn(table)} onClick={save}>
              {t('用这三档')}
            </Button>
            <Button size="sm" variant="ghost" onClick={onDone}>
              {on ? t('不换了') : t('先不设')}
            </Button>
          </div>
        </>
      ) : (
        <>
          <p className="text-body text-subtle">
            {t('现在的三档没有动：{tiers}', {
              tiers: REF_TIERS.map((tier) => text(`@${tier}`)).join(t('，')),
            })}
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" onClick={onDone}>
              {t('完成')}
            </Button>
            <Button size="sm" variant="secondary" onClick={() => setChange(true)}>
              {t('把三档换成这家')}
            </Button>
          </div>
        </>
      )}
    </div>
  )
}

/** 换了模型，原来那个模型的强度、上下文不能带过来：强度新模型不一定认，上下文是按旧模型填的 */
export const blank = (model: string) => TierSetting.parse({ model })
