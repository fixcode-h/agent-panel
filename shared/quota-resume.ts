/**
 * 额度用完、被限流、供应商出故障后自动接上（Agent 模式扩展 1，设计稿 4 期加上故障）。两个设置都默认关，由用户事先授权：
 * - 到点自动继续：这一轮因为额度用完 / 被限流失败，且知道什么时候恢复时，对话进入「等额度恢复」，到点由面板继续；
 * - 备用顺序：用户排好「这个模型不行就换哪个」，可以跨供应商、跨 CLI；按顺序换一个接着做。
 *   额度用完、限流、以及断网 / 5xx / 没有响应（CLI 和面板自己的重试都用完之后）都按它换。
 * 两条都在对话里写一行说清楚做了什么，不违反「错误一律显示给用户，不悄悄重试」。
 *
 * 只看失败那一行的告警分类（shared/alerts.ts 按 CLI 的报错归类），不看模型回复的文字（ADR 0041、0049）。
 * 这里只放结构和判定（纯函数，有单测）；执行在 server/tasks/quota-resume.ts。
 */
import { z } from 'zod'
import { keyProvider, REF_SEP } from './providers/ref.ts'
import type { AlertKind, CliLimits } from './schema.ts'

/**
 * 备用顺序里的一项，三种写法：
 * - 「供应商::模型」，cli 为空：哪家的哪个模型，用谁跑由面板配（新加的都是这种）
 * - 只有 cli + 裸模型名：老写法，按那个 CLI 自己的设置跑
 * - 只有 cli：这个 CLI 的默认模型
 */
export const QuotaFallback = z.object({
  cli: z.string().trim().max(40).default(''),
  model: z.string().trim().max(200).default(''),
})
export type QuotaFallback = z.infer<typeof QuotaFallback>

export const QuotaResumeSettings = z
  .object({
    /** 到点自动继续：知道恢复时间（或被限流）时等到点再继续 */
    waitReset: z.boolean().catch(false).default(false),
    /** 按备用顺序换模型接着做 */
    fallback: z.boolean().catch(false).default(false),
    order: z.array(QuotaFallback).max(12).catch([]).default([]),
  })
  .prefault({})
export type QuotaResumeSettings = z.infer<typeof QuotaResumeSettings>

/**
 * 这个对话里的临时改道：from 这一家（或这一家的这个模型）出了问题，之后都改用 to。
 * 只记改道，不改对话自己选的模型、角色和全局三档：清掉它就原样换回去；工作流的节点、派出去的子任务也靠它换。
 * 谁在用：shared/providers/redirect.ts 的 convRun（对话）、agentRunWith（节点）。
 * 用户在这个对话里自己换了模型、或点了「换回去」就清掉，不自动换回
 */
export const ProviderSwap = z.object({
  /** 运行的键（shared/providers/ref.ts 的 runKey）；整家都不通时是「供应商::*」 */
  from: z.string(),
  to: QuotaFallback,
  at: z.string().default(''),
})
export type ProviderSwap = z.infer<typeof ProviderSwap>
/** 一个对话最多记几条改道 */
export const SWAP_MAX = 12

/**
 * 对话上的记录：同一条输入（用户最近一条消息）之后自动接了几次、换过哪些模型、在等到什么时候。
 * 用户发了新消息（input 变了）就从头算；until 在新的一轮开始时清掉
 */
export const QuotaResumeState = z.object({
  input: z.string().default(''),
  n: z.number().int().min(0).default(0),
  /**
   * 这条要求之后失败过的（含失败时正在用的那个），写运行的键；老记录是「CLI:模型」：换模型时不再换回去。
   * 换到的那个没失败就不记：工作流里另一个节点用的是别家、也断了时，同一个备用还能接着给它用
   */
  tried: z.array(z.string()).max(30).default([]),
  /** 等到这个时刻自动继续（ISO） */
  until: z.string().optional(),
  // 只在等到点时有。供应商出故障不等，不写进来：旧版本不认识新值，整个对话会读不出来
  reason: z.enum(['quota', 'rate_limit']).optional(),
  /** 临时改道，按先后；不跟着 input 清（换了供应商之后的每一轮都要按它走） */
  swaps: z.array(ProviderSwap).max(SWAP_MAX).optional(),
})
export type QuotaResumeState = z.infer<typeof QuotaResumeState>

/** 同一条输入之后最多自动接几次（换模型和到点继续合计）：兜住反复失败、来回切换 */
export const QUOTA_AUTO_MAX = 6
/** 被限流又不知道什么时候恢复：等这么久再试 */
export const RATE_LIMIT_WAIT_MS = 5 * 60_000
/** 恢复时间太远（超过这么久）就不等了：多半是读错了，或者是要充值的那种 */
export const RESET_WAIT_MAX_MS = 8 * 24 * 3600_000
/** 到点后再多等一会儿：重置时刻服务端那边可能还没刷新 */
export const RESET_SLACK_MS = 60_000

export const fallbackKey = (f: { cli: string; model: string }) => `${f.cli}:${f.model}`

type Msg = {
  role: string
  step?: string
  id: string
  transient?: boolean
  alert?: { kind: AlertKind; level: string; detail?: string }
}

/** 用户最近一条消息的 id：自动接的次数按它分段 */
export function lastInputId(messages: Msg[]): string {
  for (let i = messages.length - 1; i >= 0; i--)
    if (messages[i].role === 'user' && !messages[i].step) return messages[i].id
  return ''
}

/** 换供应商的原因：额度用完、被限流、供应商出故障（断网、5xx、一直没响应） */
export type SwitchKind = 'quota' | 'rate_limit' | 'outage'

/** 报错里的 5xx：502 / 503 / 504 已经归成 gateway，这里认剩下的（500、520 这些），它们会落到「CLI 执行失败」里 */
const SERVER_ERROR =
  /\b5\d\d\b.{0,80}\b(?:error|internal|server|unknown)\b|\b(?:status|code|error|http)\b\W{0,4}5\d\d\b|internal server error/i

/** 这类失败是不是供应商那边出了故障：换一家多半能接着做。密钥无效不算，那要用户去改 */
export const isOutage = (kind: AlertKind, detail: string) =>
  kind === 'network' ||
  kind === 'gateway' ||
  kind === 'no_response' ||
  (kind === 'cli_exit' && SERVER_ERROR.test(detail.slice(0, 2000)))

export interface SwitchFailure {
  kind: SwitchKind
  /** 报错那一行自己的分类：写原因、写警告行用 */
  alert: AlertKind
  detail: string
  /** 出错的节点；对话自己这一轮是空串 */
  step: string
}

/** 一条报错能不能靠换供应商接着做：额度、限流、故障 */
export function switchable(kind: AlertKind, detail = '', step = ''): SwitchFailure | undefined {
  if (kind === 'quota' || kind === 'rate_limit') return { kind, alert: kind, detail, step }
  return isOutage(kind, detail) ? { kind: 'outage', alert: kind, detail, step } : undefined
}

/**
 * 这一轮失败能不能靠换供应商接着做，只看最后一条红色告警（到用户最近一条消息为止）；黄色的是 CLI 自己在重试，那时候还没失败：
 * - 对话：看对话自己的，派出去的子任务失败不算这一轮的；
 * - 工作流运行：给 failed（现在停在失败上的节点），看节点自己那条。收尾时写在对话里的「某节点执行失败，原因见节点里的错误」
 *   没有原因（它带 transient），跳过；别的不属于节点的报错（目录没了、面板自己抛错）换供应商没用，到它就停
 */
export function switchFailure(messages: Msg[], failed?: ReadonlySet<string>): SwitchFailure | undefined {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]
    const step = m.step ?? ''
    if (m.role === 'user' && !step) return undefined
    if (m.alert?.level !== 'error') continue
    if (failed ? (step ? !failed.has(step) : m.transient) : step) continue
    return failed && !step ? undefined : switchable(m.alert.kind, m.alert.detail, step)
  }
  return undefined
}

/** 这条改道管不管这次运行：正好是这个模型，或者整家都换 */
export const swapHits = (s: ProviderSwap, key: string) => s.from === key || s.from === `${keyProvider(key)}${REF_SEP}*`

/**
 * 记一条改道：出故障的整家换掉，额度用完、限流的只换这个模型（同一家别的模型可能还能用）。
 * 同一个 from 只留最新的，新的总排在最后：用的时候按先后走一遍（shared/providers/redirect.ts）
 */
export function addSwap(
  swaps: readonly ProviderSwap[] | undefined,
  o: { kind: SwitchKind; key: string; to: QuotaFallback; at: string },
): ProviderSwap[] {
  const from = o.kind === 'outage' ? `${keyProvider(o.key)}${REF_SEP}*` : o.key
  return [...(swaps ?? []).filter((s) => s.from !== from), { from, to: o.to, at: o.at }].slice(-SWAP_MAX)
}

/**
 * 报错原文里写的恢复时间（毫秒时间戳），认不出返回 undefined：
 * - Claude Code 老版本：`Claude AI usage limit reached|1736000000`（秒）；
 * - 「try again in 1 hour 37 minutes」「resets in 2 days」这类相对时间；
 * - Claude Code 新版本：`resets 3am`、`resets 3:30pm`（本机时区，取下一个这个时刻）；网关的 `resets 03:49`（24 小时制）
 */
export function resetFromText(text: string, now: number): number | undefined {
  const epoch = /\|(\d{10})\b/.exec(text)
  if (epoch) return Number(epoch[1]) * 1000
  // 只取「in」后面一小段里的「数字 + 单位」：「in 2 days, upgrade…」后面的字不影响
  const rel = /(?:try again|resets?|available)\s+in\s+([\d\sa-z,]{1,60})/i.exec(text)
  if (rel) {
    let ms = 0
    for (const [, n, u] of rel[1].matchAll(/(\d+)\s*([a-z]+)/gi)) {
      const unit = u.toLowerCase()
      const k = unit.startsWith('d')
        ? 86400_000
        : unit.startsWith('h')
          ? 3600_000
          : unit.startsWith('m')
            ? 60_000
            : unit.startsWith('s')
              ? 1000
              : 0
      ms += Number(n) * k
    }
    if (ms > 0) return now + ms
  }
  const clock = /resets?\s+(?:at\s+)?(\d{1,2})(?::(\d{2}))?\s*(am|pm)\b/i.exec(text)
  if (clock) {
    let h = Number(clock[1]) % 12
    if (clock[3].toLowerCase() === 'pm') h += 12
    const d = new Date(now)
    d.setHours(h, Number(clock[2] ?? 0), 0, 0)
    if (d.getTime() <= now) d.setDate(d.getDate() + 1)
    return d.getTime()
  }
  // 网关的并发超限：`resets 03:49`（24 小时制、本机时区，取下一个这个时刻；摸底报告第 10 条）
  const clock24 = /resets?\s+(?:at\s+)?([01]?\d|2[0-3]):([0-5]\d)\b/i.exec(text)
  if (clock24) {
    const d = new Date(now)
    d.setHours(Number(clock24[1]), Number(clock24[2]), 0, 0)
    if (d.getTime() <= now) d.setDate(d.getDate() + 1)
    return d.getTime()
  }
  return undefined
}

/**
 * CLI 推来的额度窗口里的恢复时间：用满的窗口里最晚的那个（几个窗口都满了要等最晚的）；
 * 标着被限流但没有哪个窗口满（只推了部分窗口）时取最早的那个
 */
export function resetFromLimits(limits: CliLimits | null | undefined, now: number): number | undefined {
  const future = (limits?.windows ?? []).filter((w) => w.resetsAt && w.resetsAt > now)
  const full = future.filter((w) => w.usedPercent >= 99)
  if (full.length) return Math.max(...full.map((w) => w.resetsAt!))
  if (limits?.limited && future.length) return Math.min(...future.map((w) => w.resetsAt!))
  return undefined
}

export type QuotaPlan =
  | { type: 'switch'; to: QuotaFallback; state: QuotaResumeState }
  | { type: 'wait'; until: number; known: boolean; state: QuotaResumeState }
  | { type: 'none'; why: 'off' | 'max' | 'unknown' | 'far' | 'exhausted'; state?: QuotaResumeState }

/**
 * 这一轮失败后怎么接：先按备用顺序换一个还没用过的；换完了（或没开）再看能不能等到点。
 * usable：这一项现在能不能用（供应商还在、CLI 装了而且启用着），由调用方判断。
 * keys：正在用的和备用的各是「谁家的哪个模型」（shared/settings.ts 的 runKeyOf）；不给按「CLI:模型」比（老写法）。
 * 供应商出故障时一定要给：同一家的别的模型也不通，要跳过
 */
export function planQuotaResume(o: {
  settings: QuotaResumeSettings
  kind: SwitchKind
  detail: string
  current: { cli: string; model: string }
  keys?: { current: string; of: (f: QuotaFallback) => string }
  input: string
  state?: QuotaResumeState
  limits?: CliLimits | null
  now: number
  usable: (f: QuotaFallback) => boolean
}): QuotaPlan {
  const { settings: s, now } = o
  const canSwitch = s.fallback && s.order.length > 0
  // 出故障不知道什么时候好，「到点自动继续」管不到它
  if (o.kind === 'outage' ? !canSwitch : !s.waitReset && !canSwitch) return { type: 'none', why: 'off' }
  const keyOf = o.keys?.of ?? fallbackKey
  const currentKey = o.keys?.current ?? fallbackKey(o.current)
  const prev = o.state?.input === o.input ? o.state : undefined
  const tried = new Set(prev?.tried ?? [])
  tried.add(currentKey)
  const base: QuotaResumeState = {
    input: o.input,
    n: prev?.n ?? 0,
    tried: [...tried].slice(-30),
    ...(o.kind !== 'outage' && { reason: o.kind }),
    ...(o.state?.swaps && { swaps: o.state.swaps }),
  }
  if (base.n >= QUOTA_AUTO_MAX) return { type: 'none', why: 'max', state: base }
  const next = { ...base, n: base.n + 1 }
  if (s.fallback) {
    const down = o.kind === 'outage' ? keyProvider(currentKey) : ''
    const to = s.order.find((f) => {
      const key = keyOf(f)
      return !tried.has(key) && !(down && keyProvider(key) === down) && o.usable(f)
    })
    if (to) return { type: 'switch', to, state: next }
  }
  // 备用的都用过了、又没开到点继续
  if (!s.waitReset || o.kind === 'outage') return { type: 'none', why: 'exhausted', state: base }
  const at = resetFromText(o.detail, now) ?? resetFromLimits(o.limits, now)
  if (at === undefined) {
    // 额度用完又不知道什么时候恢复（多半要充值）：等也没用
    if (o.kind === 'quota') return { type: 'none', why: 'unknown', state: base }
    const until = now + RATE_LIMIT_WAIT_MS
    return { type: 'wait', until, known: false, state: { ...next, until: new Date(until).toISOString() } }
  }
  if (at - now > RESET_WAIT_MAX_MS) return { type: 'none', why: 'far', state: base }
  const until = Math.max(at + RESET_SLACK_MS, now + RESET_SLACK_MS)
  return { type: 'wait', until, known: true, state: { ...next, until: new Date(until).toISOString() } }
}

/** 对话里写的恢复时刻：同一天只写时分，否则带上月日（面板跑在用户本机，用本机时区） */
export function untilText(at: number, now: number): string {
  const d = new Date(at)
  const p = (n: number) => String(n).padStart(2, '0')
  const hm = `${p(d.getHours())}:${p(d.getMinutes())}`
  return new Date(now).toDateString() === d.toDateString() ? hm : `${p(d.getMonth() + 1)}-${p(d.getDate())} ${hm}`
}
