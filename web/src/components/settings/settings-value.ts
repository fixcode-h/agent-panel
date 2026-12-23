import type { Settings } from '@shared/schema'
import { CLIS } from '@shared/clis'
import { defaultCli, orderClis } from '@shared/settings'
import { cliDraftValue, toCliDrafts, type CliDraft } from '@/components/settings/cli-draft'
import { generalChecks, generalValues, toGeneralDraft, type GeneralDraft } from '@/components/settings/general-draft'

/** 设置页上由各分区编辑、一起自动保存的几块（「常规」和 CLI 草稿另算，见 GeneralDraft、CliDraft） */
export type SettingsForm = Pick<
  Settings,
  | 'elementPicker'
  | 'proxy'
  | 'networkProxyEnabled'
  | 'githubSources'
  | 'autoCheckUpdates'
  | 'grantRemember'
  | 'appearance'
  | 'apis'
  | 'modelCatalog'
  | 'usagePricingModel'
>

const toSettingsForm = (s: Settings): SettingsForm => ({
  elementPicker: s.elementPicker,
  proxy: s.proxy,
  networkProxyEnabled: s.networkProxyEnabled,
  githubSources: s.githubSources,
  autoCheckUpdates: s.autoCheckUpdates,
  grantRemember: s.grantRemember,
  appearance: s.appearance,
  apis: s.apis,
  modelCatalog: s.modelCatalog,
  // 用量统计的计价模型（存在设置里，跟着自动保存）
  usagePricingModel: s.usagePricingModel,
})

/** 整个设置页的草稿。别的地方自己保存的字段（额度恢复、经验、保活……）不在这里 */
export interface SettingsDraft {
  general: GeneralDraft
  form: SettingsForm
  clis: Record<string, CliDraft>
  cliOrder: string[]
  defCli: string
}

export const toSettingsDraft = (s: Settings): SettingsDraft => ({
  general: toGeneralDraft(s),
  form: toSettingsForm(s),
  clis: toCliDrafts(s),
  cliOrder: orderClis(CLIS, s.cliOrder, (c) => s.clis[c.id]?.enabled !== false).map((c) => c.id),
  defCli: defaultCli(s),
})

/** 草稿对应的设置，只有设置页管的字段。数字项填错时用 saved 里存着的值（见 generalValues） */
export const draftValue = (d: SettingsDraft, saved: Settings): Partial<Settings> => ({
  ...generalValues(d.general, generalChecks(d.general), saved),
  ...d.form,
  proxy: d.form.proxy.trim(),
  clis: Object.fromEntries(Object.entries(d.clis).map(([id, c]) => [id, cliDraftValue(c)])),
  cliOrder: d.cliOrder,
  defaultCli: d.defCli,
})
