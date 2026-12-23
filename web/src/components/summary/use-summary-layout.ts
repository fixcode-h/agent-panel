import { SummaryLayout } from '@shared/summary/layout'
import { useData } from '@/lib/data'
import { toast } from '@/lib/toast'

/**
 * 工作总结的写法和操作偏好（settings.summary，ADR 0101）：报告页、提炼页、设置页共用这一个入口读和改。
 * 改了直接存设置（和 QuotaResumeGroup 一样自己保存），只提交改的这几项
 */
export function useSummaryLayout() {
  const { settings, patchSettings } = useData()
  const layout = SummaryLayout.parse(settings?.summary ?? {})
  const save = async (patch: Partial<SummaryLayout>) => {
    try {
      await patchSettings({ summary: patch })
    } catch (e) {
      toast.error((e as Error).message)
    }
  }
  return { layout, save }
}
