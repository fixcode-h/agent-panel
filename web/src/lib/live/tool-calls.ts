/**
 * 工具网关的调用记录（ADR 0084）：设置「调用记录」页先按契约取一页，之后跟着服务端推送的 tool-call 事件走（新记录、补上执行结果），不轮询。
 */
import { useEffect, useRef } from 'react'
import type { CallRecord } from '@shared/tool-gateway/types'
import { openPageStream } from './page-stream'

/** 每来一条（新的或补了结果的）调一次 onCall；断开后重新连上时调 onReconnect：中间的记录没推到，要重取 */
export function useToolCallFeed(onCall: (r: CallRecord) => void, onReconnect: () => void) {
  const cb = useRef(onCall)
  const again = useRef(onReconnect)
  // 回调每次渲染都是新的：放进 ref，事件流只开一次
  useEffect(() => {
    cb.current = onCall
    again.current = onReconnect
  })
  useEffect(() => {
    const stream = openPageStream()
    stream.on('tool-call', (e) => {
      try {
        cb.current((JSON.parse(e.data) as { call: CallRecord }).call)
      } catch {
        // 坏的一条推送不影响下一条
      }
    })
    stream.onReconnect(() => again.current())
    return () => stream.close()
  }, [])
}
