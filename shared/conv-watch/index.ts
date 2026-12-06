/**
 * 对话之间的等待（ADR 0099）：任务上的读写和交给 Agent 的那几句话。
 * 结构在 ./schema.ts，条件在 ./conditions.ts，查环在 ./graph.ts，界面说法在 ./text.ts；
 * 服务端的登记、盯变化、叫醒在 server/tasks/conv-watch.ts
 */
import { inLang } from '../i18n.ts'
import { WAIT_HISTORY, type ConvWait, type TaskWatch, type WaitState } from './schema.ts'
import { waitTitle, waitedFor } from './text.ts'

export * from './schema.ts'

type WithWatch = { watch?: TaskWatch }

/** 还在等的（叫醒类和启动类都算） */
export const openWaits = (t: WithWatch) => (t.watch?.waits ?? []).filter((w) => w.state === 'waiting')

/** 对话自己登记的、到了叫醒它的那一条（一个对话同时最多挂设置里的件数，界面和状态取第一条） */
export const activeWait = (t: WithWatch) => openWaits(t).find((w) => w.then === 'wake')

/** 排在别的子对话之后、前置合回再启动的那一条（create_conversation 的 after） */
export const startWait = (t: WithWatch) => openWaits(t).find((w) => w.then === 'start')

/** 在等的排前面，结束的按结束时间只留最近 WAIT_HISTORY 条 */
export function trimWaits(waits: ConvWait[]): ConvWait[] {
  const open = waits.filter((w) => w.state === 'waiting')
  const done = waits
    .filter((w) => w.state !== 'waiting')
    .sort((a, b) => (b.endedAt ?? '').localeCompare(a.endedAt ?? ''))
    .slice(0, WAIT_HISTORY)
  return [...open, ...done]
}

/** 加一条等待 */
export function pushWait(t: WithWatch, w: ConvWait) {
  t.watch = { waits: trimWaits([w, ...(t.watch?.waits ?? [])]) }
}

/** 结束一条还在等的：返回它；已经结束了（另一处刚收口）返回 undefined */
export function endWait(t: WithWatch, id: string, state: WaitState, note = '', now = new Date().toISOString()) {
  const w = t.watch?.waits.find((x) => x.id === id && x.state === 'waiting')
  if (!w || state === 'waiting') return undefined
  w.state = state
  w.endedAt = now
  w.note = note.slice(0, 1000)
  t.watch = { waits: trimWaits(t.watch!.waits) }
  return w
}

/** 被等的对象里有没有它（「N 个对话在等它」、按对象找在等的） */
export const waitsOn = (w: ConvWait, id: string) => w.state === 'waiting' && w.targets.some((x) => x.id === id)

/** 设置里能调的几项（Settings.convWait），默认值 */
export const WAIT_DEFAULTS = {
  /** 工具里先等多少秒再返回「已登记」（ADR 0067 第 5 节：一分钟内能等到的在工具里等到） */
  inlineSec: 30,
  /** 对方失败停着多久还没恢复才算等不到（分钟） */
  failGraceMin: 10,
  /** 默认超时（分钟），0 是一直等 */
  timeoutMin: 0,
  /** 一个对话同时最多挂几件 */
  maxPerConv: 1,
}

/**
 * 到了 / 等不到 / 超时 / 用户让它继续时交给 Agent 的那一句（固定中文，提示词不翻译）。
 * info 是面板补的细节：对方最后的汇报、等不到的原因、此刻的状态
 */
export function wakeLetter(
  w: ConvWait,
  how: WaitState,
  x: { info?: string; released?: string[]; now?: number } = {},
): string {
  return inLang('zh', () => {
    const what = waitTitle(w).replace(/^等/, '')
    const waited = `等了 ${waitedFor(w.since, x.now)}`
    const step = x.released?.length ? `\n被卡住的「${x.released.join('」「')}」已退回进行中。` : ''
    const info = x.info?.trim() ? `\n\n${x.info.trim()}` : ''
    switch (how) {
      case 'met':
        return `【面板】你在等的${what}，已经到了（${waited}）。接着做被卡住的部分。${step}${info}`
      case 'unreachable':
        return `【面板】你在等的${what}等不到了（${waited}）：${x.info?.trim() || '对方不会再到这个状态'}。换个做法接着做；需要父对话协调时用 message_parent（question 设为 true）。${step}`
      case 'timeout':
        return `【面板】你在等的${what}超时了（${waited}）。${x.info?.trim() ? `对方现在：${x.info.trim()}。` : ''}决定接着等（再用 message_parent 的 wait 登记一次）、换个做法，或用 message_parent（question 设为 true）请父对话协调。${step}`
      case 'skipped':
        return `【面板】用户让你不用再等${what}了：按现在的情况接着做。${step}`
      case 'forced':
        return `【面板】用户说${what}已经好了，让你直接接着做（面板判断的条件实际还没成立，以用户说的为准，不要再挂回去等）。${step}`
      default:
        return ''
    }
  })
}

/** 排在别人后面的子对话开始了（前置合回后面板启动、父对话交了消息、用户手动继续）：那条启动类等待收口 */
export function clearStartWait(t: WithWatch, note = '已经开始执行') {
  const w = startWait(t)
  return w ? endWait(t, w.id, 'met', note) : undefined
}

/** message_parent 的 wait 参数（server/panel-tools/child.ts 解析好交下来） */
export interface ConvWaitInput {
  /** 对话 id 或标题（可以写标题的一部分） */
  targets: string[]
  until: string[]
  mode?: 'all' | 'any'
  step?: string
  /** 被卡住的自己计划里的步骤 id */
  planStep?: string
  /** 超时分钟，0 一直等；不写用设置里的默认值 */
  timeoutMin?: number
  /** 为什么等（message_parent 的 text） */
  reason: string
}

/** message_parent 交下来的：登记一条，或撤掉（cancel 是等待 id，空字符串撤全部） */
export type ConvWaitRequest = { input: ConvWaitInput } | { cancel: string }

/** 在等它的对话（「N 个对话在等它」）：列表摘要里带着还在等的记录（taskSummary 的 watch），按它们算 */
export function waitersOf<T extends WithWatch & { id: string; title: string; deletedAt?: string | null }>(
  tasks: T[],
  id: string,
): { id: string; title: string; wait: ConvWait }[] {
  const out: { id: string; title: string; wait: ConvWait }[] = []
  for (const tk of tasks) {
    if (tk.deletedAt || tk.id === id) continue
    const w = openWaits(tk).find((x) => waitsOn(x, id))
    if (w) out.push({ id: tk.id, title: tk.title, wait: w })
  }
  return out
}
