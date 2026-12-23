import { useEffect, useRef, useState } from 'react'
import type { TaskLive } from '@shared/live/task-live'
import { putLive } from './store'
import { openPageStream } from './page-stream'
import type { TasksChanged } from '@shared/live/task-row'

/** 事件流连不上多久之后改用轮询兜底：EventSource 自己会重连，短暂断开不用急着轮询 */
const FALLBACK_AFTER_MS = 5000

/**
 * 任务列表变了就调 onTasks 重新拉一次；断开后（断线、在后台让出连接）重连上也拉一次，补上断开期间的变化。
 * 页面在后台、又只是更新时间变了：先记着，回到前台再拉（有对话在输出时一直在变，后台标签页不用跟着拉整份列表）。
 * 状态、标题、在等确认的请求变了，后台也照样马上拉：系统通知和标题上的数字就是给后台页面用的。
 * 返回撤掉监听的函数（事件流上的由 es.close 撤）
 */
export function onTaskList(es: ReturnType<typeof openPageStream>, onTasks: () => void) {
  let owed = false
  const run = () => {
    owed = false
    onTasks()
  }
  es.on('tasks', (e) => {
    if (document.hidden && (JSON.parse(e.data) as TasksChanged).minor) owed = true
    else run()
  })
  es.onReconnect(run)
  const onVisible = () => {
    if (!document.hidden && owed) run()
  }
  document.addEventListener('visibilitychange', onVisible)
  return () => document.removeEventListener('visibilitychange', onVisible)
}

/**
 * 全局事件流（服务端 server/tasks/page-feed.ts）：和托盘信号共用页面事件流 /api/app/events 那一条连接（page-stream.ts）。
 * - `live`：顶层对话的运行时状态变了，直接放进 live/store.ts，侧栏、标题、项目首页跟着变；
 * - `tasks`：任务列表变了，调 onTasks 重新拉一次列表（带 ETag，没变就是 304），见 onTaskList。
 *
 * 返回事件流现在通不通（down）：连不上（远程代理断开、服务重启中没有后端）时
 * 调用方改用定时轮询兜底，连上了就停掉轮询。
 */
export function useServerEvents(onTasks: () => void) {
  const cb = useRef(onTasks)
  cb.current = onTasks
  const [down, setDown] = useState(false)
  useEffect(() => {
    if (typeof EventSource === 'undefined') {
      setDown(true)
      return
    }
    const es = openPageStream()
    let lost = false
    let timer: ReturnType<typeof setTimeout> | undefined
    es.on('live', (e) => {
      const lives = JSON.parse(e.data) as Record<string, TaskLive>
      for (const [id, live] of Object.entries(lives)) putLive(id, live)
    })
    es.on('open', () => {
      clearTimeout(timer)
      setDown(false)
      lost = false
    })
    // 顶层对话的 live 重连后不用补取，连上的第一包就带着全部
    const offList = onTaskList(es, () => cb.current())
    es.on('error', () => {
      if (lost) return
      lost = true
      clearTimeout(timer)
      timer = setTimeout(() => setDown(true), FALLBACK_AFTER_MS)
    })
    return () => {
      clearTimeout(timer)
      offList()
      es.close()
    }
  }, [])
  return { down }
}
