/**
 * 等的结果回来以后，挂着它的那一项怎么收口。从 index.ts 拆出来（文件行数上限），index.ts 原样转出。
 * 结果推回来（settleWait）、和子对话对齐（index.ts 的 linkKids）、用户发话解除停点（ask-first.ts）、
 * 接着跑被结束的运行（shared/resume-kids.ts）都走同一个 settleItem，不各写一份
 */
import type { PlanItem, PlanStep, PlanWait } from './schema.ts'
import type { PlanTask } from './index.ts'
import {
  closeIfSettled,
  FAIL_PREFIX,
  HOLD_PREFIX,
  isFixNote,
  isSettled,
  needsFix,
  rollUp,
  setStatus,
  WRAP_UP,
} from './index.ts'
import { holdForUser, holdsAsk, isAskFirst, moreAfter } from './ask-first.ts'
import { waitPlans } from './wait.ts'

/** 面板写进 note 的「这一步等的运行被用户结束了」：它不是没做成，不催着修 */
export const STOPPED_NOTE = '用户结束了这次运行，没做完'

/** 因为用户结束了那次运行才标成跳过的一步：Agent 自己决定不做的不算 */
export const skippedByEnd = (x: Pick<PlanItem, 'status' | 'note'>) =>
  x.status === 'skipped' && x.note.startsWith(STOPPED_NOTE)

/** 面板写进 note 的「这一步等的子对话什么都没交」：不能显示成做完了 */
export const DROPPED_NOTE = '子对话的改动都撤掉了，不再重做'

const names = (list: PlanWait[]) => list.map((w) => `「${w.label || w.ref}」`).join('、')

/** 同一步还等着别的时，写明哪个被结束了、哪个做完了 */
function stoppedNote(waits: PlanWait[]) {
  const stopped = waits.filter((w) => w.stopped)
  if (waits.length === 1) return STOPPED_NOTE
  const done = waits.filter((w) => w.state === 'ok')
  return `${STOPPED_NOTE}：${names(stopped)}${done.length ? `；做完了的：${names(done)}` : ''}`
}

/**
 * 一项等的东西有了结果，按全部等待的样子收口：
 * - 还有没回来的：接着等
 * - 有真没做成的：退回进行中、写清要修什么（计划里没有「失败」），确实不做了由 Agent 标跳过。用户喊停的不算在里面
 * - 没有真没做成的、有用户喊停的：停在「先问用户」（more：后面还有没做完的），不用再问就标跳过；
 *   收尾步骤不标跳过——喊停的是收尾前要等的运行，推送、合并这件事本身还没定做不做
 * - 等的子对话都没交东西（dropped）：标跳过；只有一部分没交的照常标完成，备注里写清是哪个
 * - 都做成了：标完成
 * end：真正做完的时间（子对话早就合回了，现在才对上）
 */
export function settleItem(item: PlanItem, now: string, x: { more?: boolean; end?: string } = {}) {
  const waits = item.waits.filter((w) => !isAskFirst(w))
  const stopped = waits.some((w) => w.stopped)
  if (waits.some((w) => w.state === 'waiting')) {
    if (stopped) item.note = stoppedNote(waits)
    return
  }
  const wrap = (item as PlanStep).wrapUp
  const failed = waits.filter((w) => w.state === 'failed' && !w.stopped)
  if (failed.length) {
    setStatus(item, 'running', now)
    item.note = `${FAIL_PREFIX}${failed.map((w) => w.label || w.ref).join('、')}`
    return
  }
  if (stopped) {
    // Agent 已经明确不做这一步了：不重新打开
    if (isSettled(item.status)) return
    const ask = holdsAsk(item) && (x.more || !!wrap)
    setStatus(item, ask ? 'waiting' : wrap ? 'running' : 'skipped', now)
    item.note = !ask && wrap ? WRAP_UP[wrap].note : stoppedNote(waits)
    return
  }
  if (item.status !== 'waiting' || holdsAsk(item)) return
  // 收尾步骤等的只是收尾前要先回来的结果，不是收尾本身：退回进行中，推送由 Agent、合回 / 验收由面板做完再标完成
  // （用户 2026-11-05 报：子对话一收口，父对话还没推送合主干，计划就显示完成。见 docs/modules/shared/bugs）
  const dropped = waits.filter((w) => w.dropped)
  const none = !!dropped.length && dropped.length === waits.length
  // 有子对话没交、这一步已经拆成几小步自己在做（或者另外交给别人）的：那几步没做完之前它还没完，
  // 跳过、打勾的话整份计划跟着提前收起。同一步别的子对话交了也一样
  const open = !!dropped.length && (item as PlanStep).children?.some((c) => !isSettled(c.status))
  if (wrap || open) setStatus(item, 'running', now)
  else setStatus(item, none ? 'skipped' : 'done', x.end && x.end > item.startedAt ? x.end : now)
  // 等都成功了：holdWait 的「还在等它：…」和上一轮失败留下的「等的结果没成功：…」都已经过时，
  // 留着会让完成的步骤下面挂一行说明。只清面板写的这几种，Agent 自己写的备注（做了什么）留着
  if (item.note.startsWith(HOLD_PREFIX) || item.note.startsWith(STOPPED_NOTE) || isFixNote(item.note)) item.note = ''
  if (dropped.length && !wrap && !open) item.note = none ? DROPPED_NOTE : `${DROPPED_NOTE}：${names(dropped)}`
}

/** 等的结果回来以后受影响的一步；skipped 是等的子对话什么都没交、标成跳过的 */
export type WaitHit = { title: string; done: boolean; skipped?: boolean }

/**
 * 等的结果回来了：挂着它的步骤里这一项标成功或失败，这一项的等待全部结束时收口（settleItem）。
 * 返回受影响的步骤，推回对话的消息里点名让 Agent 先处理它们。
 * mark：stopped 是用户自己喊停的（结束了这次运行），计划停在「先问用户」；dropped 是子对话收掉了、什么都没交。都记在这条等待上
 */
export function settleWait(
  task: Pick<PlanTask, 'plans'>,
  kind: PlanWait['kind'],
  ref: string,
  ok: boolean,
  now = new Date().toISOString(),
  mark?: 'stopped' | 'dropped',
) {
  const stopped = mark === 'stopped' && !ok
  const hit: WaitHit[] = []
  // 提前结束（finish_plan）的计划里还挂着它的也收口，不然那一步永远「等待中」（见 waitPlans）
  const plans = waitPlans(task, kind, ref)
  const mine: PlanItem[] = []
  for (const x of plans.flatMap((p) => p.steps.flatMap((s) => [...s.children, s]))) {
    // 子对话失败过、那一步退回了「需要修复」，用户又说不做了：按还在等的收口，不然一直催父对话修一件不做了的事
    const over = (y: PlanWait) => mark === 'dropped' && y.state === 'failed'
    const w = x.waits.find((y) => y.kind === kind && y.ref === ref && (y.state === 'waiting' || over(y)))
    if (!w) continue
    if (over(w) && needsFix(x)) setStatus(x, 'waiting', now)
    w.state = ok ? 'ok' : 'failed'
    if (stopped) w.stopped = true
    if (mark === 'dropped' && ok) w.dropped = true
    mine.push(x)
  }
  if (stopped) holdForUser(task, mine, now)
  for (const plan of plans) {
    for (const s of plan.steps)
      for (const x of [...s.children, s]) {
        if (!mine.includes(x)) continue
        settleItem(x, now, { more: moreAfter(task, x) })
        const left = x.waits.some((w) => w.state === 'waiting' && !isAskFirst(w))
        const skipped = !left && x.status === 'skipped' && x.waits.some((w) => w.dropped)
        hit.push({ title: x.title, done: !left && isSettled(x.status), ...(skipped && { skipped }) })
        if (x !== s && !left) rollUp(s, now)
      }
    closeIfSettled(plan, now)
    plan.updatedAt = now
  }
  return hit
}
