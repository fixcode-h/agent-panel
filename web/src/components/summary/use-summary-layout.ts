import { SummaryLayout } from '@shared/summary/layout'
import { api } from '@/lib/api'
import { useData } from '@/lib/data'
import { toast } from '@/lib/toast'

/**
 * 工作总结的写法和操作偏好（settings.summary，ADR 0101）：报告页、提炼页、设置页共用这一个入口读和改。
 * 改了直接存设置（和 QuotaResumeGroup 一样自己保存），设置页的自动保存带上最新值
 */
export function useSummaryLayout() {
  const { settings, setSettings } = useData()
  const layout = SummaryLayout.parse(settings?.summary ?? {})
  const save = async (patch: Partial<SummaryLayout>) => {
    if (!settings) return
    try {
      setSettings(await api.saveSettings({ ...settings, summary: { ...layout, ...patch } }))
    } catch (e) {
      toast.error((e as Error).message)
    }
  }
  return { layout, save }
}
