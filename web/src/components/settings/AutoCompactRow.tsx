import { MODEL_TIERS, type CliDefinition } from '@shared/clis'
import type { ApiConfig } from '@shared/accounts'
import { t } from '@shared/i18n'
import { autoCompactChosen, autoCompactPct, autoCompactTokens } from '@shared/models/auto-compact'
import { apiMappedModel } from '@shared/models/catalog'
import { autoLimits, fmtTokens } from '@shared/models/limits'
import { AUTO_COMPACT_DEFAULT } from '@shared/schema'
import { tierFallback } from '@shared/settings'
import { Select } from '@/components/ui/input'
import { useCliModels } from '@/lib/cli-models'
import { useModelCatalog } from '@/lib/model-catalog'
import { textToEnv, type CliDraft } from './cli-draft'
import { Row } from './parts'

/** 设置里「自动压缩」一行：选比例；下面写出常用的几个模型各自到多少 token 压、由谁决定 */
export function AutoCompactRow({
  def,
  draft,
  api,
  onChange,
}: {
  def: CliDefinition
  draft: CliDraft
  /** API 方式下选的接口：模型有映射时按映射到的算 */
  api?: ApiConfig
  onChange: (v: Pick<CliDraft, 'autoCompact' | 'autoCompactSet'>) => void
}) {
  const catalog = useCliModels(def.id)?.models
  const entries = useModelCatalog()?.entries
  const cs = { ...draft, env: textToEnv(draft.envText) }
  const own = !!def.autoCompactOwn
  // 没选比例时说「占到这个比例」对不上：自动按模型看，按 Agent 自己的规则就没有数可列
  const auto = own && !autoCompactChosen(draft)
  const byAgent = !auto && !draft.autoCompact
  // 三档里用到的模型，去掉重复的（没填的档位跟随默认模型）
  const used = new Map<string, number>()
  for (const { id } of MODEL_TIERS) {
    const model = draft.tiers[id].model || tierFallback(def, draft.defaultModel, id)
    const limits = autoLimits(apiMappedModel(model, api) || model, catalog, { entries, protocol: api?.protocol })
    if (model && !used.has(model)) used.set(model, draft.tiers[id].context || limits.context)
  }
  const about = (model: string, context: number) => {
    const pct = autoCompactPct(def, cs, model, api)
    if (!pct) return t('{model} 由 {cli} 自己决定', { model, cli: def.name })
    const tokens = fmtTokens(Math.round(autoCompactTokens(pct, context) / 1000) * 1000)
    return t('{model} 约 {tokens} token（{context} 的 {n}%）', { model, tokens, context: fmtTokens(context), n: pct })
  }
  return (
    <Row
      title={t('自动压缩')}
      desc={
        <>
          {byAgent
            ? t('什么时候压缩由 {cli} 自己决定', { cli: def.name })
            : auto
              ? t('每个模型什么时候压缩')
              : t('上下文占到这个比例时压缩')}
          {!byAgent &&
            [...used].map(([model, context]) => (
              <span key={model} className="block text-footnote">
                {about(model, context)}
              </span>
            ))}
        </>
      }
      hint={
        own
          ? t(
              '选「自动」时，{cli} 自家的模型什么时候压缩由它自己决定，其他模型到 {n}% 压缩。选了比例，所有模型都按这个比例。',
              { cli: def.name, n: AUTO_COMPACT_DEFAULT },
            )
          : // 能原地压缩会话的（Pi 走协议压缩）不用开新会话，只有写摘要的才这样说明
            def.autoCompact === 'panel' && def.compact === 'summary'
            ? t('对话结束一轮后自动压缩：写一份摘要，下一轮开新会话带上。')
            : undefined
      }
    >
      <Select
        aria-label={t('{cli} 自动压缩', { cli: def.name })}
        value={auto ? 'auto' : String(draft.autoCompact)}
        onChange={(e) =>
          onChange(
            e.target.value === 'auto'
              ? { autoCompact: AUTO_COMPACT_DEFAULT, autoCompactSet: false }
              : { autoCompact: Number(e.target.value), autoCompactSet: true },
          )
        }
        options={[
          ...(own ? [{ value: 'auto', label: t('自动（默认）') }] : []),
          { value: '0', label: t('按 Agent 自己的规则') },
          ...[50, 60, 70, 80, 90].map((n) => ({
            value: String(n),
            label: `${n}%${n === AUTO_COMPACT_DEFAULT && !own ? t('（默认）') : ''}`,
          })),
        ]}
      />
    </Row>
  )
}
