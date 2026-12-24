import type { Settings } from '@shared/schema'
import { defaultCli } from '@shared/settings'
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
  | 'tiers'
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
  tiers: s.tiers,
  modelCatalog: s.modelCatalog,
  // 用量统计的计价模型（存在设置里，跟着自动保存）
  usagePricingModel: s.usagePricingModel,
})

/** 整个设置页的草稿。别的地方自己保存的字段（额度恢复、经验、保活……）不在这里 */
export interface SettingsDraft {
  general: GeneralDraft
  form: SettingsForm
  clis: Record<string, CliDraft>
  /** 拖动过的顺序，没拖过是空的 */
  cliOrder: string[]
  defCli: string
}

export const toSettingsDraft = (s: Settings): SettingsDraft => ({
  general: toGeneralDraft(s),
  form: toSettingsForm(s),
  clis: toCliDrafts(s),
  // 存着什么就是什么：没拖过的照名字排，显示和拖动时才展开（use-cli-drafts.ts）。这里先展开的话，
  // 停用着的排在后面，打开它之后还留在最后，重新打开设置又跳回按名字的位置
  cliOrder: s.cliOrder,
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
