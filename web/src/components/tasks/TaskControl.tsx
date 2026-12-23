import { useState } from 'react'
import { toast } from '@/lib/toast'
import type { Task } from '@shared/schema'
import { api } from '@/lib/api'
import { useData } from '@/lib/data'
import { t } from '@shared/i18n'

/**
 * 任务的暂停 / 继续：执行中只能暂停，暂停（停止）或失败后只能继续，所以同一时间只给一个动作。
 * 暂停就是停止任务，继续时从没完成的节点接着跑（CLI 会话还在，会接着上次的上下文）。
 */
export function useTaskControl(task: Task) {
  const { upsertTask } = useData()
  const [busy, setBusy] = useState(false)
  // 暂停只在 CLI 真的处理这一轮时给；只是停在等下一句/预热时按空闲算
  const action: 'pause' | 'resume' | null = task.working
    ? 'pause'
    : task.status === 'stopped' || task.status === 'failed'
      ? 'resume'
      : null
  const run = async () => {
    if (!action || busy) return
    setBusy(true)
    try {
      upsertTask(action === 'pause' ? await api.stopTaskSummary(task.id) : await api.resumeTaskSummary(task.id))
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  return { action, busy, run, label: action === 'pause' ? t('暂停') : t('继续') }
}
