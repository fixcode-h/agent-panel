/**
 * 供应商出过问题、这个对话临时换到备用上了（shared/quota-resume.ts 的 swaps）：输入框上方一行，写明谁出过问题、现在用谁，
 * 点「换回去」回到原来选的。面板不自动换回：不知道那家好没好，换回去又断一次更烦
 */
import { useState } from 'react'
import { ArrowLeftRight, Loader2 } from 'lucide-react'
import { t } from '@shared/i18n'
import { providerName } from '@shared/providers/problem'
import { bareModel, keyProvider } from '@shared/providers/ref'
import { swapsNow } from '@shared/providers/redirect'
import type { Task } from '@shared/schema'
import { api } from '@/lib/api'
import { useData } from '@/lib/data'
import { useRunLabel } from '@/lib/model-name'
import { toast } from '@/lib/toast'
import { Button } from '@/components/ui/button'

export function SwapNote({
  task,
  onChanged,
}: {
  task: Pick<Task, 'id' | 'quotaResume'>
  onChanged: (t: Task) => void
}) {
  const { settings } = useData()
  const label = useRunLabel()
  const [busy, setBusy] = useState(false)
  const now = settings ? swapsNow(task.quotaResume?.swaps, settings) : []
  if (!settings || !now.length) return null
  // 整家都换掉的、没写模型的只写是哪一家
  const name = (key: string) =>
    bareModel(key) === '*' ? providerName(keyProvider(key), settings) : label({ cli: '', model: key })
  const text = now
    .map((s) => t('{from} 出过问题，现在临时用 {to}', { from: name(s.from) || t('原来的供应商'), to: name(s.to) }))
    .join(t('；'))
  const back = async () => {
    setBusy(true)
    try {
      onChanged(await api.clearSwaps(task.id))
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <div
      data-swap-note
      role="status"
      className="relative mx-auto mb-2 flex w-full max-w-(--content-w) items-center gap-2 rounded-(--c-card-radius) border border-line bg-(--c-card-bg) px-3 py-1.5 text-body shadow-pop"
    >
      <ArrowLeftRight className="h-3.5 w-3.5 shrink-0 text-subtle" />
      {/* 手机上一行放不下就换行，不截断：截掉的正好是「现在用的是谁」 */}
      <span className="min-w-0 flex-1 break-words">{text}</span>
      <Button
        size="sm"
        variant="secondary"
        className="h-6 shrink-0 px-2 text-xs"
        disabled={busy}
        title={t('换回这个对话原来选的，从下一轮开始')}
        onClick={() => void back()}
      >
        {busy && <Loader2 className="h-3 w-3 animate-spin" />}
        {t('换回去')}
      </Button>
    </div>
  )
}
