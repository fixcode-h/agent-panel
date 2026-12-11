import type { CliLimits } from '../../shared/schema.ts'
import { t } from '../../shared/i18n.ts'
import { claudeControl } from './claude-control.ts'

/** get_usage 回复里 rate_limits 的固定窗口：id 和面板（rate_limit_event）用的一致，minutes 给界面算窗口名 */
const FIXED: Record<string, number> = {
  five_hour: 300,
  seven_day: 10080,
  seven_day_opus: 10080,
  seven_day_sonnet: 10080,
}

/**
 * Claude Code 的账号额度：控制协议的 get_usage（和交互界面 /usage 同一份数据，来自 claude.ai 的用量接口）。
 * skip_behaviors 跳过扫描本机七天的会话记录（只要额度，不要「什么在耗额度」那一节）。
 * API Key、Bedrock、Vertex 登录时 rate_limits_available 是 false，返回 null，界面不显示额度
 */
export async function claudeUsageLimits(command: string, env: NodeJS.ProcessEnv): Promise<CliLimits | undefined> {
  const res = await claudeControl(
    command,
    env,
    { subtype: 'get_usage', skip_behaviors: true },
    t('Claude Code 没有返回账号额度'),
  )
  return parseClaudeUsage(res)
}

/** utilization 是 0~100 的百分比，resets_at 是 ISO 时间；按模型的每周窗口（model_scoped）用服务端给的名字 */
export function parseClaudeUsage(res: any): CliLimits | undefined {
  const rl = res?.rate_limits
  if (!res?.rate_limits_available || !rl || typeof rl !== 'object') return undefined
  const windows: CliLimits['windows'] = []
  const add = (id: string, w: any, minutes?: number, label?: string) => {
    if (!w || typeof w.utilization !== 'number') return
    const ms = w.resets_at ? Date.parse(w.resets_at) : NaN
    windows.push({
      id,
      usedPercent: Math.round((w.utilization_precise ?? w.utilization) * 10) / 10,
      resetsAt: Number.isFinite(ms) ? ms : undefined,
      minutes,
      ...(label ? { label } : {}),
    })
  }
  for (const [id, minutes] of Object.entries(FIXED)) add(id, rl[id], minutes)
  for (const m of Array.isArray(rl.model_scoped) ? rl.model_scoped : [])
    if (m?.display_name) add(`model:${m.display_name}`, m, 10080, String(m.display_name))
  if (!windows.length) return undefined
  return {
    windows,
    plan: typeof res.subscription_type === 'string' ? res.subscription_type : undefined,
    // 判断用完看 utilization（显示用的一位小数被封锁时也可能略低于 100）
    limited: windows.some((w) => w.usedPercent >= 100) || undefined,
    at: new Date().toISOString(),
  }
}
