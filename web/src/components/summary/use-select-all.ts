import { useEffect, useRef } from 'react'
import type { SummaryJob } from '@shared/summary'

/**
 * 提炼完默认全选（ADR 0101）：大多数条目都会要，不要的取消勾选。
 * 只在这一页看着它从「提炼中」变成「完成」时做一次：刷新后接回已完成的提炼、再次生成都不动已经挑好的
 */
export function useSelectAllWhenDone(job: SummaryJob | null, on: boolean, adopt: (ids: string[]) => void) {
  const wasRunning = useRef(false)
  useEffect(() => {
    if (job?.status === 'running') {
      wasRunning.current = true
      return
    }
    if (wasRunning.current && job?.status === 'done' && on) adopt(job.items.map((x) => x.id))
    wasRunning.current = false
    // 只看状态的变化；on、adopt 每次渲染都可能是新的
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [job?.status])
}
