/**
 * P4 服务器没响应时的短期熔断（版本管理服务，ADR 0073；只有 ./run.ts 用）：顺带跑的 p4（存盘、Agent 改文件前后的自动签出）
 * 刚等到超时过，几十秒内不再等，直接按「连不上」走现有的降级和提示。以前每存一次都要等满 60 秒。
 * 过了这段时间自动再试一次，这一次只等几秒；中间有别的 p4 命令（用户点的刷新、提交）跑通了就马上恢复。
 * 马上被拒绝的（服务没开）不算：再试也不费时间
 */
import { isInside } from '../../shared/doc-root.ts'

/** 超时一次后，多久之内不再等 */
const COOL_MS = 45_000
/** 恢复前的那次试探最多等多久 */
const PROBE_MS = 8_000
/** 这么久没再试过就当没发生：下一次照常等满 */
const FORGET_MS = 10 * 60_000
/** 连不上、而且等了这么久才知道的也算（防火墙丢包时 Windows 上约 21 秒 p4 自己报错） */
const SLOW_FAIL_MS = 3_000
const NO_CONNECTION = /connect to server failed|tcp (?:connect|receive|send)|connection timed out|partner exited/i

export interface StallOutcome {
  timedOut?: boolean
  stderr: string
  ms: number
}

export function createStall(now: () => number = Date.now) {
  /** 工作区根 → 最近一次没响应的时刻、到什么时候再试 */
  const stalled = new Map<string, { at: number; until: number }>()
  return {
    /** 这个工作区现在能不能问：wait 是还要歇多久（毫秒），limit 是这一次最多等多久 */
    check(root: string): { wait?: number; limit?: number } {
      const s = stalled.get(root)
      if (!s) return {}
      if (now() < s.until) return { wait: s.until - now() }
      if (now() - s.at > FORGET_MS) {
        stalled.delete(root)
        return {}
      }
      // 只放一个去试：同时存几个文件时，别的照样不等
      s.until = now() + PROBE_MS
      return { limit: PROBE_MS }
    },
    /** 顺带跑的一条有了结果 */
    settle(root: string, r: StallOutcome) {
      const slow = r.timedOut || (r.ms >= SLOW_FAIL_MS && NO_CONNECTION.test(r.stderr))
      if (slow) stalled.set(root, { at: now(), until: now() + COOL_MS })
      else stalled.delete(root)
    },
    /** 别的 p4 命令在 cwd 里跑通了：服务器是好的，不用再歇 */
    alive(cwd: string) {
      for (const root of stalled.keys()) if (isInside(cwd, root)) stalled.delete(root)
    },
  }
}
