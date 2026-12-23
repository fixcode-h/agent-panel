/**
 * 面板叫醒一个对话的唯一入口（wakeConv），闸门就装在里面：每次叫醒都写明是谁在叫（WakeBy），
 * 该不该叫由 holdWake 判（规则在 shared/wake.ts），调用方不用自己记得先判一遍。
 * 没叫起来的内容记进对话和收件箱，用户下次发话、点「继续执行」时一起交给它；叫没叫、谁叫的、被什么挡住记进对话日志的「叫醒」。
 *
 * 直接开新一轮的 followUp 只给用户自己的操作和这里用：scripts/lib/wake-check.mjs 会拦别处新加的直接调用。
 */
import { randomUUID } from 'node:crypto'
import { t } from '../../shared/i18n.ts'
import type { DeliveryHow, Task, TaskMessage } from '../../shared/schema.ts'
import { WAKE_BY, type WakeBy, type WakeHold } from '../../shared/wake.ts'
import { firstHeld, holdForNextTurn, noteHeldBy, takeHeld, type HeldMessage } from '../exec/delivery.ts'
import { TaskBusyError } from './helpers.ts'
import { taskLog } from './log.ts'
import { readTask } from './read.ts'
import type { TasksScope } from './scope.ts'

export type WakeMeta = Pick<TaskMessage, 'panel' | 'peer' | 'child' | 'worktree' | 'summaryCards'> & {
  /** 谁在叫 */
  by: WakeBy
  /** 发这条的对话 id：它自己正跟着停下时，这条是停下前在路上的，不叫 */
  from?: string
  /** 挡下时不替它留着：调用方有自己的去处（上报走父对话的收件箱、催促到时再算） */
  drop?: boolean
}

/** hold：没叫起来（没写 drop 的已经替它留着）；其余是这条实际怎么交出去的 */
export type WakeResult = DeliveryHow | 'hold'

type Scope = Pick<TasksScope, 'live' | 'store' | 'followUp' | 'deliver' | 'holdWake' | 'completing'>

/** 叫醒前过闸门：返回不叫的原因。用户亲手的操作不拦；对话找不到的交给 followUp 去报错 */
async function gate(s: Scope, id: string, by: WakeBy, from?: string): Promise<WakeHold | undefined> {
  if (by === 'user') return undefined
  const tk = await readTask(s, id)
  return tk ? s.holdWake(tk, { from, fromAbove: by === 'parent' }) : undefined
}

/**
 * 没叫起来的一条替它留着：对话里照常看得到（还没记的才记），收件箱里放一份，下一轮开始时连同用户的话一起交给它。
 * 写进「现在」的那一份：等待期间它可能已经开始执行，往旧对象里写会被执行器下一次落盘盖掉
 */
async function keepForLater(s: Scope, id: string, msg: TaskMessage, by: WakeBy, record = true) {
  // 正在收尾完成的先等它做完：它也在改这份记录
  await s.completing.get(id)?.catch(() => {})
  const tk = await readTask(s, id)
  if (!tk) return
  if (record && !tk.messages.some((m) => m.id === msg.id)) tk.messages.push(msg)
  if (!tk.inbox.some((x) => x.mid === msg.id))
    tk.inbox.push({
      from: msg.peer?.id ?? '',
      title: msg.peer?.title && by !== 'result' ? `${WAKE_BY[by]}「${msg.peer.title}」` : WAKE_BY[by],
      text: msg.text,
      at: msg.at,
      mid: msg.id,
      held: true,
    })
  tk.updatedAt = new Date().toISOString()
  const entry = s.live.get(id)
  if (entry) entry.rev++
  await s.store.update(id, tk)
}

/**
 * 面板替别人把一件事交给一个对话（子对话的提问交给父对话决定、计划在等的结果、后台命令的结果……）。
 * 先过闸门（见 gate）；该叫的按「正在运行」走和用户发消息同一套交付：
 * - 正在运行、这一轮还在（执行中、等下一句、预热中）→ deliver：等下一句就直接续上，能插话就插话，收不下就排到这一轮结束后；
 * - 正在运行、这一轮已经结束还在收尾 → 记进对话、排到下一轮，等它收完；收尾已经过了接着开的那一步就由这里补开；
 * - 没在运行 → 直接开新一轮。
 * 这一轮没正常结束（失败）时排着的会被丢掉：抛错让调用方在对话里留警告；是被停下的就替它留着，不当成故障。
 */
export async function wakeConv(s: Scope, id: string, text: string, meta: WakeMeta): Promise<WakeResult> {
  const { by, from, drop, ...show } = meta
  const say = (how: WakeResult, data: Record<string, unknown> = {}) => {
    taskLog(id, '叫醒', { by, from, how, ...data })
    return how
  }
  // 没有 panel 的是一条普通的用户消息（父对话交代给子对话的话）
  const msg: TaskMessage = {
    id: randomUUID(),
    role: show.panel ? 'system' : 'user',
    agentId: '',
    step: '',
    text,
    tools: [],
    ...(show.panel ? { panel: show.panel } : {}),
    ...(show.peer ? { peer: show.peer } : {}),
    ...(show.child ? { child: show.child } : {}),
    ...(show.worktree ? { worktree: show.worktree } : {}),
    ...(show.summaryCards?.length ? { summaryCards: show.summaryCards } : {}),
    at: new Date().toISOString(),
  }
  for (let i = 0; i < 3; i++) {
    const hold = await gate(s, id, by, from)
    if (hold) {
      if (!drop) await keepForLater(s, id, msg, by)
      return say('hold', { hold, kept: !drop })
    }
    const entry = s.live.get(id)
    if (!entry) {
      try {
        await s.followUp(id, { text, attachments: [], ...show })
        return say('next')
      } catch (e) {
        // 并发进来的另一条先占了执行位：下一圈按「正在运行」交给它
        if (!(e instanceof TaskBusyError)) throw e
        continue
      }
    }
    if (entry.task.status === 'running') {
      const { how } = await s.deliver(entry, msg, text, [])
      if (how === 'held') noteHeldBy(id, msg.id, by)
      return say(how)
    }
    entry.task.messages.push(msg)
    holdForNextTurn(id, msg)
    noteHeldBy(id, msg.id, by)
    entry.rev++
    await s.store.update(id, entry.task)
    await entry.done?.catch(() => {})
    // 收尾停掉的（stopReason finish）不算没正常结束：排着的这条由收尾后的新一轮接着处理
    const finished = entry.stop && entry.stopReason === 'finish'
    if (entry.task.status !== 'done' && !finished && !s.live.get(id)) {
      // 收尾的时候被停下了：不是故障，已经记进对话，收件箱里再放一份
      const late = await gate(s, id, by, from)
      if (!late) throw new Error(t('这一轮没有正常结束，消息留在对话里，发一条消息或点「继续执行」会处理'))
      if (by !== 'nudge') await keepForLater(s, id, msg, by)
      return say('held', { hold: late, kept: by !== 'nudge' })
    }
    if (!s.live.get(id))
      await followHeld(s, id).catch((e) => {
        // 又被别的消息开了新的一轮：排着的这条由那一轮结束后接着处理
        if (!(e instanceof TaskBusyError)) throw e
      })
    return say('held')
  }
  throw new TaskBusyError('任务正在执行，请等它完成或先停止')
}

/** 排着的这条是谁的：交付时记了就按记的；没记的按消息认，认不出是用户说的都当面板排的（要过闸门） */
function heldBy(q: HeldMessage, msg: TaskMessage | undefined): WakeBy {
  if (q.by) return q.by
  if (!msg || msg.role !== 'user' || msg.panel) return 'letter'
  return msg.peer?.rel === 'parent' && msg.peer.kind !== 'answer' ? 'parent' : 'user'
}

/**
 * 上一轮收完、还有排着的消息：接着处理。用户的照开新的一轮；面板和别的对话排的也过闸门，
 * 被挡下的转进收件箱（到用量上限停下的那一刻，后台结果多半正排着队），都被挡下就停在这里。
 * 每次只看排在最前面的一条：开起来的那一轮收完时再看后面的
 */
export async function followHeld(s: Scope, id: string): Promise<void> {
  await s.completing.get(id)?.catch(() => {})
  for (let q = firstHeld(id); q; q = firstHeld(id)) {
    const tk = await readTask(s, id)
    // 已经有了新的一轮：排着的由它收完时接着处理
    if (!tk || s.live.has(id)) return
    const msg = tk.messages.find((m) => m.id === q!.id)
    const by = heldBy(q, msg)
    const hold = await gate(s, id, by)
    if (!hold) return void (await s.followUp(id))
    // 判的时候排的队变了（被撤掉、被新的一轮取走）：重新看
    if (firstHeld(id) !== q) continue
    takeHeld(id)
    if (by !== 'nudge') await keepForLater(s, id, { ...(msg ?? note(q)), text: q.text }, by, false)
    taskLog(id, '叫醒', { by, how: 'hold', hold, kept: by !== 'nudge', messageId: q.id })
  }
}

/** 没记进对话的那条（面板交给新会话的要求）：只有正文 */
const note = (q: HeldMessage): TaskMessage => ({
  id: q.id,
  role: 'system',
  agentId: '',
  step: '',
  text: q.text,
  tools: [],
  at: new Date().toISOString(),
})

/**
 * 这一轮被停下，排着的消息不再接着处理：面板和别的对话排的转进收件箱（用户自己排的在对话里标「没送出去」，由用户决定重发）。
 * 只管停下的：失败的一轮由各调用方重试、留警告
 */
export async function stashHeld(s: Scope, tk: Task, lost: HeldMessage[]) {
  for (const q of lost) {
    const msg = tk.messages.find((m) => m.id === q.id)
    const by = heldBy(q, msg)
    const hold = msg && by !== 'nudge' ? await gate(s, tk.id, by) : undefined
    if (!msg || !hold) continue
    await keepForLater(s, tk.id, { ...msg, text: q.text }, by, false)
    taskLog(tk.id, '叫醒', { by, how: 'hold', hold, kept: true, messageId: q.id })
  }
}
