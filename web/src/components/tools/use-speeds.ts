import { useMemo, useRef } from 'react'

/** 按两次推送之间收到的字节算速度，平滑一下免得数字乱跳。GitHub 加速下载、百度网盘下载共用 */
export function useSpeeds(jobs: readonly { id: string; received: number }[]) {
  const last = useRef(new Map<string, { at: number; received: number; speed?: number }>())
  return useMemo(() => {
    const now = Date.now()
    const out: Record<string, number | undefined> = {}
    for (const j of jobs) {
      const prev = last.current.get(j.id)
      let speed = prev?.speed
      if (prev && j.received >= prev.received && now - prev.at > 200) {
        const cur = ((j.received - prev.received) * 1000) / (now - prev.at)
        speed = speed === undefined ? cur : speed * 0.6 + cur * 0.4
      }
      if (!prev || now - prev.at > 200 || j.received < prev.received)
        last.current.set(j.id, { at: now, received: j.received, speed })
      out[j.id] = speed
    }
    return out
  }, [jobs])
}
