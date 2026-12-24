import { useMemo } from 'react'
import { t } from '@shared/i18n'
import type { Settings } from '@shared/schema'
import { useData } from '@/lib/data'
import type { useModelCatalog } from '@/lib/model-catalog'
import { SettingsPreview } from '@/lib/models/choices'
import { QuotaResumeGroup } from '../QuotaResumeGroup'
import type { SettingsForm } from '../settings-value'
import type { SetPart } from '../use-settings-form'
import { CatalogGroup } from './CatalogGroup'
import type { ModelForm } from './model-form'
import { ProviderGroup } from './ProviderGroup'
import { TierGroup } from './TierGroup'

/**
 * 设置 →「模型」（设计稿 4 期「API 优先」）：第 1 步接供应商，第 2 步定三档，角色和对话就都能用了；
 * 下面是备用顺序和模型目录。哪个模型用哪个 Agent 跑由面板按协议配，要单独调某个 Agent 去「Agent（CLI）」
 */
export function ModelSection({
  form,
  setPart,
  catalog,
  onSection,
}: {
  form: SettingsForm
  setPart: SetPart
  catalog: ReturnType<typeof useModelCatalog>
  onSection: (s: string) => void
}) {
  const saved = useData().settings
  const { apis, tiers } = form
  const settings = useMemo(() => ({ ...(saved as Settings), apis, tiers }), [saved, apis, tiers])
  const model: ModelForm = { apis, setApis: setPart('apis'), tiers, setTiers: setPart('tiers'), settings }
  return (
    <SettingsPreview.Provider value={settings}>
      <p className="text-body text-subtle">
        {t('加一家供应商，确认三档模型，就能开始用。用哪个 Agent 跑会自动配好。')}
      </p>
      <ProviderGroup form={model} />
      <TierGroup form={model} onSection={onSection} />
      <QuotaResumeGroup />
      <CatalogGroup value={form.modelCatalog} onChange={setPart('modelCatalog')} catalog={catalog} />
    </SettingsPreview.Provider>
  )
}
