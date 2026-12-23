import { useEffect, useRef } from 'react'
import type { Task } from '@shared/schema'
import { applyTaskPatch } from '@shared/live/task-push'
import { t } from '@shared/i18n'
import { putLive, takeLive } from './live/store'
import { watchTask } from './live/task-watch'

/**
 * 跟着任务的实时变化：服务端推送增量（走页面事件流那一条连接，见 ./live/task-watch.ts 和 server/tasks/push/），
 * 合并后交给 onTask。
 *
 * boot：打开对话时先拿到的那一份（GET 的结果）和它的版本（整份都在它里面时才有）。
 * 有了它才登记：带 rev 时服务端首包只补发最后一条，不用整份再传一遍；
 * 它同时是合并增量时的基线（patch 只带变化的消息）。
 *
 * hook：打开对话时的加载日志用（只有 TaskView 传）——首份完整任务到了 / 首包之前就连不上。
 */
export function useTaskStream(
  taskId: string,
  onTask: (t: Task) => void,
  hook?: { open: () => void; fail: (error: string) => void },
  boot?: { rev: string; task: Task | null } | null,
) {
  const cb = useRef(onTask)
  cb.current = onTask
  // 回调每次渲染都是新的，只存 ref，不进 effect 依赖（不然每次渲染都重新登记一遍）
  const hk = useRef(hook)
  hk.current = hook

  useEffect(() => {
    // 第一份还没拿到（GET 还没回来）先不登记：没有基线，服务端发的增量合并不了
    if (!boot) return
    let last = boot.task
    // 已经收到过服务端的第一包：之后再断开是「重连中」，不算这次加载失败
    let opened = false
    // 首包还没到时会反复失败（一直在重试），只报第一次
    let failed = false
    return watchTask(taskId, {
      rev: boot.rev,
      onPush(p) {
        let next: Task
        // live（运行时状态）放进 live/store.ts，任务记录里不带它（见 web/src/lib/live/store.ts）
        if (p.kind === 'full') next = takeLive(p.task)
        else {
          // 没有基线、或者合完条数对不上（漏了一段）：重新要一份整的
          if (!last || last.id !== taskId) return false
          if (p.change) {
            const { live, ...set } = p.change.set
            putLive(taskId, live)
            next = applyTaskPatch(last, { change: { ...p.change, set }, messages: p.messages })
          } else next = applyTaskPatch(last, { meta: takeLive(p.meta), messages: p.messages })
          if (next.messages.length !== p.total) return false
        }
        // 首包可能是整份也可能是增量（带 rev 登记时服务端只补发增量）：两种都算连上了
        if (!opened) {
          opened = true
          hk.current?.open()
        }
        last = next
        cb.current(next)
        return true
      },
      onFail() {
        if (opened || failed) return
        failed = true
        hk.current?.fail(t('实时更新连接失败，正在重连'))
      },
    })
  }, [taskId, boot])
}
