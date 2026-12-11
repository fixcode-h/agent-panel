/**
 * 命令在哪跑的规则（ADR 0103 第 3.4 节）：一条命令放 CLI 自己的命令工具里跑（前台），还是交给面板跑（run_background）。
 * 三层，前面的优先：用户在项目设置里定的（pin）> 固定分类表（shared/command-scope.ts）> 面板按前台实际跑的情况学到的。
 * 这里是学习和判定的纯逻辑；存盘在 server/command-rules/，守卫经 classifySegment 用
 */
import { z } from 'zod'

/** 前台跑超过这么久算慢 */
export const SLOW_MS = 60_000
/** 输出超过这么多字算吵：原样进上下文太占地方，交给面板跑只回提炼后的结果 */
export const NOISY_CHARS = 4000
/** 每条命令留最近几次：看多数，偶尔慢一次不算 */
export const KEEP_RUNS = 5

export const CommandRun = z.object({
  ms: z.number(),
  /** 输出的字数 */
  chars: z.number().default(0),
  at: z.string(),
})
export type CommandRun = z.infer<typeof CommandRun>

/** 用户定的：panel 总是交给面板跑，fg 总是前台（固定分类表也不拦） */
export const CommandPin = z.enum(['panel', 'fg'])
export type CommandPin = z.infer<typeof CommandPin>

export const CommandRule = z.object({
  runs: z.array(CommandRun).default([]),
  pin: CommandPin.optional(),
})
export type CommandRule = z.infer<typeof CommandRule>

/** 判定：在哪跑、谁定的、为什么 */
export interface CommandVerdict {
  where: 'panel' | 'fg'
  by: 'pin' | 'learned'
  /** slow：多数时候超过一分钟；noisy：多数时候输出过长 */
  why?: 'slow' | 'noisy'
  /** slow 时最近一次慢的用时 */
  ms?: number
}

/** 记一次正常跑完的前台命令（卡住、失败、被停的调用方不要记）：只留最近 KEEP_RUNS 次 */
export function addRun(rule: CommandRule | undefined, run: CommandRun): CommandRule {
  return { ...rule, runs: [...(rule?.runs ?? []), run].slice(-KEEP_RUNS) }
}

/** 学到的结论：最近几次里过半慢（或过半吵）才算，后来变快了自己会翻回去；没有结论返回 undefined */
export function learned(rule: CommandRule | undefined): CommandVerdict | undefined {
  const runs = rule?.runs ?? []
  if (!runs.length) return undefined
  const slow = runs.filter((r) => r.ms >= SLOW_MS)
  if (slow.length * 2 > runs.length) return { where: 'panel', by: 'learned', why: 'slow', ms: slow.at(-1)!.ms }
  const noisy = runs.filter((r) => r.chars >= NOISY_CHARS)
  if (noisy.length * 2 > runs.length) return { where: 'panel', by: 'learned', why: 'noisy' }
  return undefined
}

/** 这条命令按规则在哪跑：用户定的优先，其次学到的；都没有返回 undefined（按固定分类表走） */
export function verdictOf(rule: CommandRule | undefined): CommandVerdict | undefined {
  if (rule?.pin) return { where: rule.pin, by: 'pin' }
  return learned(rule)
}

/** 项目设置里的一行 */
export const CommandRuleView = z.object({
  /** 命令的名字（shared/command-scope.ts 的 commandKey：npm run build、dotnet test 这种） */
  key: z.string(),
  pin: CommandPin.optional(),
  /** 现在按规则在哪跑；没有结论（跑得快、输出也不长）时是 fg */
  where: z.enum(['panel', 'fg']),
  by: z.enum(['pin', 'learned', 'none']),
  why: z.enum(['slow', 'noisy']).optional(),
  /** 记了几次 */
  runs: z.number(),
  /** 最近一次的用时和时间（只有用户定的、还没跑过时没有） */
  lastMs: z.number().optional(),
  lastAt: z.string().optional(),
})
export type CommandRuleView = z.infer<typeof CommandRuleView>

export function ruleView(key: string, rule: CommandRule): CommandRuleView {
  const v = verdictOf(rule)
  const last = rule.runs.at(-1)
  return {
    key,
    ...(rule.pin ? { pin: rule.pin } : {}),
    where: v?.where ?? 'fg',
    by: v?.by ?? 'none',
    ...(v?.why ? { why: v.why } : {}),
    runs: rule.runs.length,
    ...(last ? { lastMs: last.ms, lastAt: last.at } : {}),
  }
}

/** 列表：用户定的在前，其次学到要交给面板跑的，再按最近跑的时间倒序 */
export function ruleViews(rules: Record<string, CommandRule>): CommandRuleView[] {
  const rank = (v: CommandRuleView) => (v.pin ? 0 : v.where === 'panel' ? 1 : 2)
  return Object.entries(rules)
    .map(([k, r]) => ruleView(k, r))
    .sort((a, b) => rank(a) - rank(b) || (b.lastAt ?? '').localeCompare(a.lastAt ?? '') || a.key.localeCompare(b.key))
}
