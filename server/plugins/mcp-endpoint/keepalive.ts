import type { Context } from 'hono'
import { streamSSE } from 'hono/streaming'

/** 长等待期间多久发一次进度：要远短于 Claude Code「300 秒没有回应也没有进度就掐断」（CLAUDE_CODE_MCP_TOOL_IDLE_TIMEOUT） */
export const KEEPALIVE_MS = 20_000

/** 客户端给这次调用带的进度令牌（params._meta.progressToken）；没带返回 undefined */
export const progressTokenOf = (m: any): string | number | undefined => {
  const x = m?.params?._meta?.progressToken
  return typeof x === 'string' || typeof x === 'number' ? x : undefined
}

/**
 * 会等很久的 MCP 请求（等用户点授权卡、等子任务、等下一句）用事件流回：等待期间定期发进度，有结果再写回去。
 * 带了 progressToken 的发真正的 notifications/progress——Claude Code 对 MCP 工具「300 秒没有回应也没有进度」就掐断，
 * SSE 注释行不算进度（2026-11-26 复盘 P1-4 wait_agents 被掐断；2026-12-09 插件授权卡等到一半被掐断、对话接着跑完收尾）；
 * 没带的只能写注释行防 HTTP 空闲断开。客户端断开时 signal 触发，调用方据此取消还在等的事
 */
export function streamWithKeepalive(
  c: Context,
  msgs: any[],
  run: (signal: AbortSignal) => Promise<unknown[]>,
  intervalMs = KEEPALIVE_MS,
) {
  return streamSSE(c, async (stream) => {
    const ac = new AbortController()
    stream.onAbort(() => ac.abort(new Error('客户端已断开')))
    const tokens = msgs.map(progressTokenOf).filter((x) => x !== undefined)
    let ticks = 0
    const beat = setInterval(() => {
      ticks++
      try {
        if (!tokens.length) stream.write(': ping\n\n').catch(() => {})
        for (const progressToken of tokens)
          stream
            .writeSSE({
              data: JSON.stringify({
                jsonrpc: '2.0',
                method: 'notifications/progress',
                params: { progressToken, progress: ticks, message: '还在等' },
              }),
            })
            .catch(() => {})
      } catch {}
    }, intervalMs)
    try {
      const outs = (await run(ac.signal)).filter(Boolean)
      for (const out of outs) await stream.writeSSE({ data: JSON.stringify(out) })
    } finally {
      clearInterval(beat)
    }
  })
}
