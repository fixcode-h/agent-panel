import { useEffect, useRef } from 'react'
import type { Task } from '@shared/schema'
import type { TaskPatchPush } from '@shared/live/task-push'
import { t } from '@shared/i18n'
import { takeLive } from './live/store'
import { watchTask } from './live/task-watch'

/** 把推送来的增量合到当前任务上：任务本身整体替换，消息按 id 替换或追加 */
export function mergePatch(task: Task, p: Pick<TaskPatchPush, 'meta' | 'messages'>): Task {
  const messages = task.messages.slice()
  // 流式输出时增量几乎都是最后一两条：先从尾部找，找不到再建全量索引。
  // 以前每个增量（每 200ms 一次）都给全部消息建一次 Map，长对话里白白 O(全部消息)
  const ix: { map?: Map<string, number> } = {}
  const find = (id: string) => {
    for (let i = messages.length - 1, n = 0; i >= 0 && n < 8; i--, n++) if (messages[i].id === id) return i
    ix.map ??= new Map(messages.map((m, i) => [m.id, i]))
    return ix.map.get(id)
  }
  for (const m of p.messages) {
    const i = find(m.id)
    if (i === undefined) {
      ix.map?.set(m.id, messages.length)
      messages.push(m)
    } else messages[i] = m
  }
  return { ...p.meta, messages } as Task
}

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
          next = mergePatch(last, { ...p, meta: takeLive(p.meta) })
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
