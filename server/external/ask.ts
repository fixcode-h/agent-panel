/**
 * 在外面那个 Agent 自己的窗口里问用户（ADR 0114，做法见 server/plugins/mcp-endpoint/elicit.ts）：
 * 排队、判断弹没弹出来、窗口里写什么、没同意时回给 Agent 什么话。只有明确点了同意才算同意
 */
import { ASK_FAST_MS, ASK_MS, ASK_QUEUE_MS } from '../../shared/external/limits.ts'
import { t } from '../../shared/i18n.ts'
import { log } from '../log.ts'
import type { EndpointCallCtx } from '../plugins/mcp-endpoint/http.ts'
import type { ElicitResult } from '../plugins/mcp-endpoint/elicit.ts'
import type { Elicit } from '../plugins/mcp-endpoint/job-box.ts'
import { taskMap } from '../runtime/task-state.ts'
import type { ExtSession } from './sessions.ts'

/** 弹窗等用户多久。端到端测试改短，不用真等 100 秒 */
export const ASK_WAIT_MS = Number(process.env.AGENT_PANEL_OUTSIDE_ASK_MS) || ASK_MS

/** queued：前一个弹窗排了 40 秒还没点完；gone：弹着的时候连接断了，或挂起后没人来取 */
export type AskOutcome = 'yes' | 'no' | 'timeout' | 'cannot' | 'queued' | 'gone'

/** 没轮到弹。ElicitResult 里没有这一种，借 gone 多带一个记号：任务箱原样传回来，这里认得出 */
const QUEUED = { how: 'gone', queued: true } as const satisfies ElicitResult & { queued: true }

export function outcomeOf(r: ElicitResult): AskOutcome {
  if (r.how === 'gone') return 'queued' in r ? 'queued' : 'gone'
  if (r.how === 'timeout') return 'timeout'
  // 人不可能这么快，是客户端自己回的：claude -p、codex exec、设成从不询问时回拒绝或取消；
  // Codex 从不询问又开着完全访问（--yolo）时 1 毫秒回「同意」，窗口根本没出来过，不能当成用户点的
  if (r.ms < ASK_FAST_MS) return 'cannot'
  return r.how === 'accept' ? 'yes' : 'no'
}

const turns = taskMap<Promise<void>>('external.ask') // 会话 id → 前面几个弹窗都点完了

/** 排队拿弹窗的位置，返回用完时调的函数；ms 内没轮到、或者 signal 中止了返回 undefined，位置让给后面的 */
async function takeTurn(id: string, ms: number, signal?: AbortSignal): Promise<(() => void) | undefined> {
  const before = turns.get(id)
  let free = () => {}
  const mine = new Promise<void>((r) => (free = r))
  const all = (before ?? Promise.resolve()).then(() => mine)
  turns.set(id, all)
  void all.then(() => turns.get(id) === all && turns.delete(id))
  if (!before) return free
  let stop = () => {}
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<false>((r) => {
    stop = () => r(false)
    timer = setTimeout(stop, ms)
    signal?.addEventListener('abort', stop, { once: true })
    if (signal?.aborted) stop()
  })
  const mineNow = await Promise.race([before.then(() => true), late])
  clearTimeout(timer)
  signal?.removeEventListener('abort', stop)
  if (mineNow) return free
  free()
  return undefined
}

export interface PopupOptions {
  /** 这次调用还剩多少时间：弹窗排着的时候 Codex 还在计时，剩得不够就少排一会儿 */
  left?: () => number
  /** 窗口开出来时调，返回关掉时调的：开着的时间不算进这次调用 */
  onOpen?: () => () => void
  /** 这次调用自己的取消信号 */
  signal?: AbortSignal
}

/**
 * 这次调用手里的弹窗：同一个会话一次只弹一个，轮到了才真的弹，timeoutMs 从弹出来那一刻算。
 * 给开头的询问用，也交给任务箱给执行中的询问用：排的是窗口，不是「挂着等人来取结果」的那段时间
 */
export function popupOf(s: Pick<ExtSession, 'id'>, elicit: EndpointCallCtx['elicit'], o: PopupOptions = {}): Elicit {
  return async (message, x) => {
    // 客户端没声明能弹：和「弹不出来」同一种写法
    if (!elicit) return { how: 'cancel', ms: 0 }
    const signals = [o.signal, x.signal].filter((v) => !!v)
    const signal = signals.length ? AbortSignal.any(signals) : undefined
    const free = await takeTurn(s.id, Math.min(ASK_QUEUE_MS, o.left?.() ?? ASK_QUEUE_MS), signal)
    if (!free) return signal?.aborted ? { how: 'gone' } : QUEUED
    try {
      if (signal?.aborted) return { how: 'gone' }
      const closed = o.onOpen?.()
      try {
        const got = await elicit(message, { timeoutMs: x.timeoutMs, ...(signal && { signal }) })
        // 用户说「明明没弹」「我刚点就说弹不出来」时，看日志里这个数就知道是哪一种
        if (outcomeOf(got) === 'cannot') log.info('external', '确认窗口马上就被回掉，当成弹不出来', { ...got })
        return got
      } finally {
        closed?.()
      }
    } finally {
      free()
    }
  }
}

const WHAT_MAX = 200

/**
 * 放进用户的确认窗口之前去掉终端转义、控制字符（换行留着），还有零宽、改变书写方向的字符：
 * 它们能让窗口里显示的和真要跑的不是同一句
 */
export function plain(text: string, max = WHAT_MAX): string {
  const s = text
    // oxlint-disable-next-line no-control-regex -- 要去掉的正是终端转义
    .replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, '')
    .replace(/\r\n?/g, '\n')
    // oxlint-disable-next-line no-control-regex -- 要去掉的正是控制字符
    .replace(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/g, ' ')
    .replace(/[\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, '')
    .trim()
  return s.length > max ? `${s.slice(0, max - 1)}…` : s
}

/** 窗口里的文字，跟面板的界面语言。canAllow：改权限表能让它以后不问，总是要问的那几种不写这句 */
export function askText(a: { what: string; project?: string; canAllow: boolean }): string {
  return [
    t('Agent 面板：{what}', { what: a.what }),
    a.project && t('项目：{name}', { name: a.project }),
    t('{n} 秒内没点就不执行。', { n: ASK_WAIT_MS / 1000 }) +
      (a.canAllow ? t('不想每次都问：面板 → 挂载到 Agent → 外面能做什么。') : ''),
  ]
    .filter(Boolean)
    .join('\n')
}

/** 从窗口里的文字取回「要做什么」：作业挂着等人来问时，编号的状态里要写它 */
export function askedWhat(message: string): string {
  const [first = ''] = message.split('\n')
  const lead = t('Agent 面板：{what}', { what: '' }).trimEnd()
  return first.startsWith(lead) ? first.slice(lead.length).trim() : first
}

export interface Refused {
  /** 要做什么 */
  what: string
  /** 改哪一行能不问；总是要问的没有 */
  row?: string
  cliName: string
}

const PLACE = '面板「设置 → Agent → 挂载到 Agent → 外面能做什么」'

/** 没同意时回给 Agent 的话：每一种的下一步不一样，不能都说成「用户拒绝了」 */
export function refusalText(o: Exclude<AskOutcome, 'yes'>, r: Refused): string {
  if (o === 'no') return `用户没有同意：${r.what}。不要换别的办法做同一件事，先问用户想怎么办。`
  if (o === 'timeout')
    return `没有执行：等了 ${ASK_WAIT_MS / 1000} 秒用户没有确认，窗口已经作废，之后再点也不算。要做就再调一次。`
  if (o === 'queued') return '没有执行：前面还有一个确认窗口没点。等用户点完再调一次。'
  if (o === 'gone') return '没有执行：确认窗口还开着时连接断了，或者一直没人来取结果。要做就再调一次。'
  const why = `没有执行：这一步要先问用户，但 ${r.cliName} 现在弹不出确认窗口（非交互运行、设成了从不询问，或者不到 1 秒就回掉了）。`
  return r.row
    ? `${why}请用户到${PLACE}把「${r.row}」改成直接做，再调一次。`
    : `${why}这一步每次都要用户点头：请用户在能弹窗的会话里做，或者到面板里做。`
}

export const deniedText = (row: string) =>
  `没有执行：「${row}」在面板里设成了不许。用户要做的话，到${PLACE}改。不要换别的办法绕过。`
