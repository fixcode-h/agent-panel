import { useEffect, useRef } from 'react'
import type { Task } from '@shared/schema'
import { stopReasonText } from '@shared/task'
import { pendingAction } from '@shared/user-action'
import { t } from '@shared/i18n'
import { setBaseTitle } from './page-signal'
import { useLiveOf } from './live/store'
import type { TaskLive } from '@shared/live/task-live'
import { countBusy, initialTitleState, nextTitleState, titleFor, titleWait, type TitleState } from './title-count'
import { local } from '@/lib/prefs'

const KEY = 'notify-task-done'

export const notifySupported = () => typeof Notification !== 'undefined'
export function notifyEnabled() {
  try {
    return notifySupported() && Notification.permission === 'granted' && local.get(KEY) !== '0'
  } catch {
    return false
  }
}
/** 打开 / 关闭任务完成通知；打开时向浏览器申请权限，返回最终是否开启 */
export async function setNotify(on: boolean) {
  local.set(KEY, on ? '1' : '0')
  if (!on || !notifySupported()) return false
  const p = Notification.permission === 'default' ? await Notification.requestPermission() : Notification.permission
  return p === 'granted'
}

const TEXT: Record<string, string> = { done: t('任务已完成'), failed: t('任务失败了') }

/**
 * 标题里显示正在执行的任务数。数量什么时候改由 title-count.ts 的状态机决定，
 * 这里只按它给的时机改标题：同一时间最多排一个定时器。
 */
function useRunningTitle(tasks: Task[], liveOf: (t: Task) => TaskLive) {
  const count = useRef(0)
  count.current = countBusy(tasks.map(liveOf))
  const state = useRef<TitleState | null>(null)
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const shown = useRef('')
  const tick = useRef(() => {})
  tick.current = () => {
    clearTimeout(timer.current)
    timer.current = undefined
    const now = Date.now()
    const prev = state.current ?? initialTitleState(count.current, now)
    const next = nextTitleState(prev, count.current, now)
    state.current = next
    const title = titleFor(next.shown)
    if (title !== shown.current) {
      shown.current = title
      setBaseTitle(title)
    }
    const wait = titleWait(next, now)
    if (wait !== undefined) timer.current = setTimeout(() => tick.current(), wait)
  }
  useEffect(() => {
    tick.current()
  }, [tasks, liveOf])
  useEffect(() => {
    // 后台标签页的定时器会被浏览器拖慢，切回来时按当前状态重算一次，别停在旧数字上
    const onVisible = () => {
      if (document.visibilityState === 'visible') tick.current()
    }
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      document.removeEventListener('visibilitychange', onVisible)
      clearTimeout(timer.current)
      timer.current = undefined
    }
  }, [])
}

/**
 * 任务从执行中变成完成 / 失败时：页面不在前台就发系统通知；标签页标题显示正在执行的任务数。
 * 跑很久的工作流不用一直盯着页面。
 */
export function useTaskNotifications(tasks: Task[], open: (task: Task) => void) {
  const prev = useRef(new Map<string, { status: Task['status']; done: string; needs: number }>())
  const asked = useRef(new Set<string>())
  const openRef = useRef(open)
  openRef.current = open
  // 运行时状态（后代在等你的个数、在跑的数量）读服务端给的 live（web/src/lib/live/store.ts）
  const liveOf = useLiveOf()
  useRunningTitle(tasks, liveOf)
  useEffect(() => {
    const before = prev.current
    const next = new Map(
      tasks.map((task) => [
        task.id,
        { status: task.status, done: task.turnDoneAt ?? '', needs: liveOf(task).childrenNeeds },
      ]),
    )
    prev.current = next
    // 新出现的确认请求：页面不在前台时也通知
    const reqs = new Set(tasks.flatMap((task) => (task.requests ?? []).map((r) => r.id)))
    const fresh = tasks.filter((task) => (task.requests ?? []).some((r) => !asked.current.has(r.id)))
    const first = !asked.current.size && !before.size
    asked.current = reqs
    if (!before.size || !document.hidden || !notifyEnabled()) return
    if (!first)
      for (const task of fresh)
        try {
          const n = new Notification(t('Agent 需要你确认'), {
            body: t('{task}：{request}', { task: task.title, request: task.requests[0].title }),
            tag: `ask:${task.id}`,
          })
          n.onclick = () => {
            window.focus()
            openRef.current(task)
            n.close()
          }
        } catch {
          // 浏览器不让发通知（权限被收回、不支持）：不影响对话
        }
    for (const task of tasks) {
      const was = before.get(task.id)
      if (!was) continue
      // 子对话的确认请求不在这份列表里（列表只有顶层对话）：按父对话上「后代在等你」的个数变多来通知，
      // 不然子对话卡在权限确认上、页面又在后台时，用户一点提示都收不到（实测报告问题 1）
      if (liveOf(task).childrenNeeds > was.needs)
        try {
          const n = new Notification(t('子对话需要你确认'), { body: task.title, tag: `child-ask:${task.id}` })
          n.onclick = () => {
            window.focus()
            openRef.current(task)
            n.close()
          }
        } catch {
          // 浏览器不让发通知（权限被收回、不支持）：不影响对话
        }
      // 完成以 CLI 完成一轮为准：预热、等下一句、切走后进程退出都不算
      const doneTurn = !!task.turnDoneAt && task.turnDoneAt !== was.done
      const ended = was.status === 'running' && (task.status === 'failed' || task.status === 'stopped')
      if (!ended && !doneTurn) continue
      // 这一轮停在「等你操作」：说清要你去做什么，不报「任务已完成」让人以为做完了
      const act = doneTurn && !ended ? pendingAction(task) : undefined
      const text = act
        ? t('等你操作：{title}', { title: act.title })
        : ended
          ? task.status === 'stopped'
            ? // 中断不等于用户按了暂停：说清是谁结束的（父对话收尾、面板重启、换 CLI 等）
              t('任务中断：{reason}', { reason: stopReasonText(task.stopReason) })
            : TEXT.failed
          : TEXT.done
      try {
        const n = new Notification(text, { body: task.title, tag: task.id })
        n.onclick = () => {
          window.focus()
          openRef.current(task)
          n.close()
        }
      } catch {
        // 有的浏览器（例如手机上）只允许 Service Worker 发通知
      }
    }
  }, [tasks, liveOf])
}
