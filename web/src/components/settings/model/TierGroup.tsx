import { useState } from 'react'
import { ChevronRight } from 'lucide-react'
import { CLIS, MODEL_TIERS } from '@shared/clis'
import { t } from '@shared/i18n'
import { apiMappedModel } from '@shared/models/catalog'
import { autoLimits, fmtTokens, limitSupport } from '@shared/models/limits'
import { bareModel, modelRef, type RefTier } from '@shared/providers/ref'
import { pickTier, REF_TIERS, tiersOn } from '@shared/providers/tiers'
import { tierRows, type TierRow } from '@shared/providers/view'
import { agentRun, orderClis, runCliSettings } from '@shared/settings'
import type { TierSetting } from '@shared/settings-schema'
import { defaultEffortOptions, effortValue, modelEfforts } from '@/lib/cli-style'
import { runMode, useCliDef, useCliModels } from '@/lib/cli-models'
import { useModelCatalog } from '@/lib/model-catalog'
import { tierLabel, useLoggedIn } from '@/lib/models/choices'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Select } from '@/components/ui/input'
import { ModelPicker, RunNote } from '@/components/ui/model-picker'
import { Group, Row } from '../parts'
import { blank } from './ConfirmTiers'
import type { ModelForm } from './model-form'
import { SmallContext, TokenField, UnknownModel } from './ModelLimits'
import { suggestFor, takeOverTiers } from './provider-ops'
import { Step } from './ProviderGroup'

/**
 * 设置 →「模型」第 2 步：高、中、低三档各用哪家的哪个模型。角色和对话没指定模型、只选了档位的都按它走。
 * - 还没有供应商也没登录账号：没东西可选，引到第 1 步或者 Agent 的登录页；
 * - 有供应商、没定三档，默认 Agent 也没登录：按那家预选；
 * - 没启用（一档都没填）：照旧跟随默认 Agent 自己的三档，写出来是什么，点了「改成在这里选」才接管
 */
export function TierGroup({ form, onSection }: { form: ModelForm; onSection: (s: string) => void }) {
  const { settings, tiers, setTiers, setApis } = form
  const [editing, setEditing] = useState(false)
  const logged = useLoggedIn()
  const entries = useModelCatalog()?.entries
  const on = tiersOn(tiers)
  const rows = tierRows(settings)
  // 登录状态还没读到时先不写「先加一家」，免得闪一下
  const empty = !on && !form.apis.length && logged?.length === 0
  const takeOver = () => {
    const next = takeOverTiers(settings)
    setApis(next.apis)
    setTiers(next.tiers)
    setEditing(true)
  }
  if (empty)
    return (
      <Group title={t('三档模型')} aside={<Step n={2} text={t('高、中、低各用哪个')} />}>
        <div className="flex flex-col items-start gap-2 text-body text-subtle">
          <p>{t('先加一家供应商，这里会按它的模型预选好三档。')}</p>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
            {accountClis(settings).map((c) => (
              <Button key={c.id} variant="link" onClick={() => onSection(`cli:${c.id}`)}>
                {t('用 {cli} 的账号登录', { cli: c.name })} →
              </Button>
            ))}
          </div>
        </div>
      </Group>
    )
  // 存了供应商、当时没确认三档（先存下来、本机识别到的没带模型）：默认 Agent 又没登录、没绑接口，
  // 跟着它跑不起来，直接按这家预选，不让用户去「改成在这里选」搬一份空的
  const ready = form.apis.find((a) => a.models.length)
  if (!on && !editing && ready && logged?.length === 0 && !agentRun({ cli: '', model: '' }, settings).api)
    return (
      <Group title={t('三档模型')} aside={<Step n={2} text={t('高、中、低各用哪个')} />}>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <p className="min-w-0 flex-1 text-body text-subtle">
            {t('还没定三档。按 {name} 的模型预选好，看一眼就能用。', { name: ready.name })}
          </p>
          <Button
            size="sm"
            onClick={() => {
              const s = suggestFor(ready, entries)
              const of = (tier: RefTier) => blank(modelRef(ready.id, s[tier]))
              setTiers((prev) => ({ ...prev, high: of('high'), medium: of('medium'), low: of('low') }))
            }}
          >
            {t('预选三档')}
          </Button>
        </div>
      </Group>
    )
  if (!on && !editing) return <Following rows={rows} onTakeOver={takeOver} onSection={onSection} />
  return (
    <Group title={t('三档模型')} aside={<Step n={2} text={t('高、中、低各用哪个')} />}>
      {REF_TIERS.map((tier) => (
        <TierEditRow
          key={tier}
          tier={tier}
          form={form}
          onChange={(v) => setTiers((prev) => ({ ...prev, [tier]: v }))}
        />
      ))}
      <Row
        title={t('没选模型时用')}
        desc={t('角色和对话都没选模型时用它')}
        hint={t(
          '角色可以只选档位：执行时换成这里对应的模型和思考强度，改这里所有选了档位的角色一起换。点名用某个 Agent 的角色和对话不看这里，用那个 Agent 自己的三档。',
        )}
      >
        <ModelPicker
          tiers
          add={false}
          aria-label={t('没选模型时用')}
          value={tiers.defaultModel || '@high'}
          onChange={(v) => setTiers((prev) => ({ ...prev, defaultModel: v === '@high' ? '' : v }))}
        />
      </Row>
      <div>
        <Button
          variant="link"
          className="text-footnote text-subtle"
          title={t('清空这里的三档，角色和对话回到用默认 Agent 自己的设置')}
          onClick={() => {
            setTiers({ high: blank(''), medium: blank(''), low: blank(''), defaultModel: '' })
            setEditing(false)
          }}
        >
          {t('不用这里的三档，跟随默认 Agent')}
        </Button>
      </div>
    </Group>
  )
}

/** 能在面板里登录账号的 Agent（定义里写了登录命令） */
const accountClis = (settings: ModelForm['settings']) =>
  orderClis(CLIS, settings.cliOrder).filter((c) => !!c.auth?.login.length)

/** 没启用全局三档：写清现在实际用的是什么 */
function Following({
  rows,
  onTakeOver,
  onSection,
}: {
  rows: TierRow[]
  onTakeOver: () => void
  onSection: (s: string) => void
}) {
  const cli = rows[0]?.cli ?? ''
  const name = rows[0]?.providerName
  return (
    <Group title={t('三档模型')} aside={<Step n={2} text={t('高、中、低各用哪个')} />}>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <p className="min-w-0 flex-1 text-body text-subtle">
          {t('现在跟随默认 Agent 自己的三档（{name}）。', { name })}{' '}
          <Button variant="link" className="inline" onClick={() => onSection(`cli:${cli}`)}>
            {t('去看看')}
          </Button>
        </p>
        <Button size="sm" variant="secondary" onClick={onTakeOver}>
          {t('改成在这里选')}
        </Button>
      </div>
      <div className="flex flex-col gap-2">
        {rows.map((r) => (
          <div key={r.tier} className="flex items-center gap-3 text-body">
            <span className="w-12 shrink-0 text-muted">{t('{tier}档', { tier: tierLabel(r.tier) })}</span>
            <span className="min-w-0 truncate font-mono text-footnote">{r.model || t('自动')}</span>
          </div>
        ))}
      </div>
    </Group>
  )
}

/** 一档：模型、思考强度；上下文和最大输出默认收起。缺的那一档写清由谁补 */
function TierEditRow({ tier, form, onChange }: { tier: RefTier; form: ModelForm; onChange: (v: TierSetting) => void }) {
  const { settings, tiers } = form
  const value = tiers[tier]
  const picked = pickTier(tiers, tier)
  const filled = picked?.filled ? picked.from : undefined
  const label = t('{tier}档', { tier: tierLabel(tier) })
  const hint = MODEL_TIERS.find((x) => x.id === tier)?.hint
  return (
    <div className="flex flex-col gap-2" data-tier={tier}>
      <div className="grid grid-cols-[minmax(0,1fr)_7rem] items-center gap-x-2 gap-y-2 sm:grid-cols-[7.5rem_minmax(0,1fr)_8rem] sm:gap-x-3">
        <span className="flex min-w-0 flex-col">
          <span className="text-prose font-medium">{label}</span>
          <span className="truncate text-caption text-subtle" title={hint}>
            {hint}
          </span>
        </span>
        {/* 手机上模型单独占一行：和强度挤一行时，供应商名后面的模型名全被截掉 */}
        <div className="min-w-0 max-sm:order-last max-sm:col-span-2">
          <ModelPicker
            add={false}
            aria-label={t('{tier}档用的模型', { tier: tierLabel(tier) })}
            value={value.model}
            allowEmpty={
              filled
                ? t('没有{tier}档，用{from}档的补', { tier: tierLabel(tier), from: tierLabel(filled) })
                : t('先空着')
            }
            // 换了模型，原来的强度、上下文是按旧模型填的，回到新模型的默认
            onChange={(model) => onChange(blank(model))}
          />
        </div>
        {value.model ? <TierEffort tier={tier} form={form} value={value} onChange={onChange} /> : <span />}
      </div>
      <div className="flex flex-col gap-2 sm:pl-[8.25rem]">
        {value.model ? (
          <>
            <RunNote model={value.model} />
            <TierLimits tier={tier} settings={settings} value={value} onChange={onChange} />
          </>
        ) : (
          filled && (
            <p className="text-caption text-subtle">
              {t('现在用的是：{model}', { model: tierRows(settings).find((r) => r.tier === tier)?.model ?? '' })}
            </p>
          )
        )}
      </div>
    </div>
  )
}

/** 这一档实际怎么跑：由谁跑、它报的模型列表、接口的映射，强度和上下文都按它算 */
function useTierRun(tier: RefTier, settings: ModelForm['settings']) {
  const run = agentRun({ cli: '', model: `@${tier}` }, settings)
  const def = useCliDef(run.cli, runMode(run))
  const models = useCliModels(run.cli, runMode(run))?.models
  return { run, def, models, api: run.problem ? undefined : runCliSettings(settings, run).api }
}

function TierEffort({
  tier,
  form,
  value,
  onChange,
}: {
  tier: RefTier
  form: ModelForm
  value: TierSetting
  onChange: (v: TierSetting) => void
}) {
  const { run, def, api } = useTierRun(tier, form.settings)
  if (!def) return <span />
  const list = modelEfforts(def, run.model)
  const byModel = api?.modelEfforts?.[bareModel(value.model)]
  const auto = byModel || def.models.find((m) => m.id === run.model)?.defaultEffort
  return (
    <Select
      aria-label={t('{tier}档的思考强度', { tier: tierLabel(tier) })}
      value={effortValue(def, auto, list, value.effort)}
      onChange={(e) => onChange({ ...value, effort: e.target.value })}
      // 只列这一档实际用的模型支持的强度：模型不认的强度 CLI 会启动即报错退出
      options={defaultEffortOptions(def, auto, list)}
    />
  )
}

function TierLimits({
  tier,
  settings,
  value,
  onChange,
}: {
  tier: RefTier
  settings: ModelForm['settings']
  value: TierSetting
  onChange: (v: TierSetting) => void
}) {
  const [open, setOpen] = useState(false)
  const { run, def, models, api } = useTierRun(tier, settings)
  const entries = useModelCatalog()?.entries
  if (run.problem || !def) return null
  const mapped = apiMappedModel(run.model, api)
  const auto = autoLimits(mapped || run.model, models, { entries, protocol: api?.protocol })
  const can = limitSupport(def)
  const context = value.context || auto.context
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(!open)}
        aria-expanded={open}
        className="flex w-fit cursor-pointer flex-wrap items-center gap-x-1.5 gap-y-1 text-caption text-subtle hover:text-fg"
      >
        <ChevronRight className={cn('h-3.5 w-3.5 shrink-0 transition-transform', open && 'rotate-90')} />
        <span>
          {t('上下文')} <span className="font-mono text-footnote text-muted">{fmtTokens(context)}</span>
        </span>
        <span aria-hidden>·</span>
        <span>
          {t('最大输出')}{' '}
          <span className="font-mono text-footnote text-muted">{fmtTokens(value.maxOutput || auto.maxOutput)}</span>
        </span>
        {mapped && <span className="text-accent-text">{t('映射 {model}', { model: mapped })}</span>}
      </button>
      <SmallContext context={context} />
      {open && (
        <div className="grid grid-cols-1 gap-2 rounded-lg bg-field/50 p-2.5 sm:grid-cols-2 sm:gap-3">
          <TokenField
            label={t('上下文')}
            value={value.context}
            auto={auto.context}
            onChange={(v) => onChange({ ...value, context: v })}
            title={can.context ? undefined : t('{cli} 不接受这项设置，只用于面板估算上下文占用', { cli: def.name })}
          />
          <TokenField
            label={t('最大输出')}
            value={value.maxOutput}
            auto={auto.maxOutput}
            disabled={!can.maxOutput}
            onChange={(v) => onChange({ ...value, maxOutput: v })}
            title={can.maxOutput ? undefined : t('{cli} 不接受最大输出的设置', { cli: def.name })}
          />
        </div>
      )}
      {!auto.matched && !mapped && <UnknownModel model={run.model} limits={auto} protocol={api?.protocol} />}
    </>
  )
}
