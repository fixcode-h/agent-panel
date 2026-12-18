import { useEffect, useState } from 'react'

/**
 * 当前时间；active 时每秒刷新一次（显示执行时长）。
 * 只是让「几分钟后」「已经跑了多久」这类按时间算的显示往前走，不去服务端取数据；不用那么勤的给 everyMs
 */
export function useNow(active: boolean, everyMs = 1000) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    setNow(Date.now())
    if (!active) return
    const t = setInterval(() => setNow(Date.now()), everyMs)
    return () => clearInterval(t)
  }, [active, everyMs])
  return now
}
