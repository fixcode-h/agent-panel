/**
 * 对话之间的等待（ADR 0099）：盯被等对话的变化、到了 / 等不到 / 超时叫醒等的一方、面板重启时恢复。
 * 判定在 shared/conv-watch/，这里只管读写、计时和叫醒；登记、撤掉、等待条按钮在 ./conv-watch-api.ts。
 * 面板按对话状态判断，不叫醒父对话 AI（设计稿 designs/子对话等待其他对话-设计稿.md 第 9 节第 1 条）。
 * 只管叫醒类（then: wake）；启动类（create_conversation 的 after）照旧由 server/tasks/after-deps.ts 处理
 */
import {
  activeWait,
  endWait,
  waitsOn,
  openWaits,
  wakeLetter,
  type ConvWait,
  type WaitState,
} from '../../shared/conv-watch/index.ts'
import { judgeWait, type TargetView } from '../../shared/conv-watch/conditions.ts'
import { waitTitle } from '../../shared/conv-watch/text.ts'
import { targetView } from '../../shared/conv-watch/view.ts'
import { t, inLang } from '../../shared/i18n.ts'
import { releaseWait } from '../../shared/plan/index.ts'
import type { Task } from '../../shared/schema.ts'
import type { ConvWaitSetting } from '../../shared/settings-schema.ts'
import { taskDeleted } from '../../shared/task.ts'
import { log } from '../log.ts'
import { getSettings } from '../settings.ts'
import { cancelOwn, cancelStopped, register, userNote, watchRoutes } from './conv-watch-api.ts'
import { unacceptedCounted } from './children/unaccepted.ts'
import { currentTask, metaTask, readTask } from './read.ts'
import type { TasksScope } from './scope.ts'
import { onTaskChange } from './store.ts'

/** 被等的对话变了以后多久再判：一轮结束时连着落好几次盘，攒一下只判一次 */
const SETTLE_DEBOUNCE_MS = 300
/** 兜底扫一遍（超时、失败宽限期、漏掉的变化） */
export const WATCH_SWEEP_MS = 60_000
/** 到了时带给 Agent 的对方汇报最多多少字 */
const INFO_MAX = 1500

export type Ended = { state: WaitState; letter: string }

/** 服务的状态：各阶段的函数都显式拿它（不写大闭包，docs/lessons/structure.md） */
export interface WatchCtx {
  sc: TasksScope
  settingsOf: () => Promise<ConvWaitSetting>
  /** 被等的对话 → 在等它的对话 */
  byTarget: Map<string, Set<string>>
  /** 工具里还在等着（inlineSec 内）的等待：收口时直接把那句话当工具结果返回，不另外叫醒 */
  inline: Map<string, (r: Ended) => void>
  /** 对方失败停着从什么时候开始（等的一方 + 等待 id）：宽限期过了还没恢复才算等不到 */
  failedSince: Map<string, number>
  timers: Map<string, ReturnType<typeof setTimeout>>
  /** 同一个等的一方的判定串行：两次变化撞在一起时不会收口两遍 */
  locks: Map<string, Promise<unknown>>
}

export function indexWait(cx: WatchCtx, waiter: string, w: ConvWait) {
  for (const tg of w.targets) {
    const set = cx.byTarget.get(tg.id) ?? new Set<string>()
    set.add(waiter)
    cx.byTarget.set(tg.id, set)
  }
}

function unindex(cx: WatchCtx, waiter: string, tk: Task) {
  const still = new Set(openWaits(tk).flatMap((w) => (w.then === 'wake' ? w.targets.map((x) => x.id) : [])))
  for (const [id, set] of cx.byTarget) if (!still.has(id) && set.delete(waiter) && !set.size) cx.byTarget.delete(id)
}

export function serial<T>(cx: WatchCtx, id: string, fn: () => Promise<T>): Promise<T> {
  const prev = cx.locks.get(id) ?? Promise.resolve()
  const next = prev.then(fn, fn)
  const tail = next.catch(() => {})
  cx.locks.set(id, tail)
  void tail.then(() => {
    if (cx.locks.get(id) === tail) cx.locks.delete(id)
  })
  return next
}

export async function persist(sc: TasksScope, tk: Task) {
  tk.updatedAt = new Date().toISOString()
  const e = sc.live.get(tk.id)
  if (e) e.rev++
  await sc.store.update(tk.id, tk)
}

async function viewOf(sc: TasksScope, id: string): Promise<TargetView | undefined> {
  await unacceptedCounted(id)
  const tk = await currentTask(sc, id)
  if (!tk) return undefined
  return targetView(tk, (await sc.liveOf(tk)).state)
}

/** 到了时交给它的细节：每个被等对话的最后汇报 / 总结 */
export async function metInfo(sc: TasksScope, w: ConvWait) {
  const parts: string[] = []
  for (const tg of w.targets) {
    const tk = await currentTask(sc, tg.id)
    if (!tk) continue
    const plan = tk.plans?.at(-1)
    const said = (plan?.doneAt && plan.summary.trim()) || sc.lastReply(tk) || tk.summary || ''
    if (said.trim()) parts.push(`「${tk.title}」最后说：${said.trim()}`)
  }
  const s = parts.join('\n\n')
  return s.length > INFO_MAX ? `${s.slice(0, INFO_MAX)}…` : s
}

/** 收口一条：记结局、放开计划里卡住的那一步、叫醒（工具里还在等的直接交回）。已经结束了返回 false */
export async function settle(cx: WatchCtx, waiterId: string, wid: string, state: WaitState, info = '') {
  const { sc } = cx
  const tk = await readTask(sc, waiterId)
  const w = tk?.watch?.waits.find((x) => x.id === wid && x.state === 'waiting')
  if (!tk || !w) return false
  const now = new Date().toISOString()
  const note = inLang('zh', () =>
    state === 'met'
      ? `等到了：${waitTitle(w)}`
      : state === 'canceled'
        ? `不等了：${waitTitle(w)}`
        : `${waitTitle(w)}：${info || state}`,
  )
  endWait(tk, wid, state, info || note, now)
  const released = releaseWait(tk, 'conv', wid, note, now)
  await persist(sc, tk)
  unindex(cx, waiterId, tk)
  cx.failedSince.delete(`${waiterId}\n${wid}`)
  log.info('task', '对话等待收口', { task: waiterId, wait: wid, state })
  const back = cx.inline.get(wid)
  if (state === 'canceled') {
    back?.({ state, letter: '' })
    return true
  }
  const letter = wakeLetter(w, state, { info: state === 'met' ? await metInfo(sc, w) : info, released })
  if (back) {
    back({ state, letter })
    return true
  }
  // 用户在等待条上点「已经好了」「不等了」是亲手的操作，不受叫醒闸门拦；到了、等不到、超时是面板替它盯的
  const by = state === 'forced' || state === 'skipped' ? ('user' as const) : ('watch' as const)
  const wake = () =>
    void sc
      .wakeConv(waiterId, letter, { panel: 'watch', by })
      .catch(sc.alertOn(waiterId, 'delivery', t('等的对话到了，但没能叫醒它：发一条消息或点「继续执行」会接着做')))
  // 等的一方正停在 wait_results 里：直接当工具结果交回，不另外叫醒（CLI 断开没人收时照常叫醒）
  if (!sc.inlineJobs.claim(wid, letter, wake)) wake()
  return true
}

/** 一条还在等的现在怎样：到了 / 等不到 / 失败过了宽限期 / 超时就收口；返回打勾有没有变 */
async function judgeOne(cx: WatchCtx, waiterId: string, w: ConvWait, st: ConvWaitSetting, now: number) {
  const views = new Map<string, TargetView>()
  for (const tg of w.targets) {
    const v = await viewOf(cx.sc, tg.id)
    if (v) views.set(tg.id, v)
  }
  const v = judgeWait(w, views)
  const changed = JSON.stringify(v.marks) !== JSON.stringify(w.marks)
  w.marks = v.marks
  const key = `${waiterId}\n${w.id}`
  if (v.kind === 'met') return void (await settle(cx, waiterId, w.id, 'met'))
  if (v.kind === 'never') return void (await settle(cx, waiterId, w.id, 'unreachable', v.why))
  if (v.failedHold) {
    const since = cx.failedSince.get(key) ?? now
    cx.failedSince.set(key, since)
    if (now - since >= st.failGraceMin * 60_000) {
      const why = inLang('zh', () => `对方失败停着超过 ${st.failGraceMin} 分钟还没恢复`)
      return void (await settle(cx, waiterId, w.id, 'unreachable', why))
    }
  } else cx.failedSince.delete(key)
  if (w.timeoutAt && now >= new Date(w.timeoutAt).getTime()) {
    const actual = [...views.values()].map((x) => `「${x.title}」${x.actual ?? ''}`).join('；')
    return void (await settle(cx, waiterId, w.id, 'timeout', actual))
  }
  return changed
}

/** 判一次这个对话挂着的叫醒类等待 */
export function evaluate(cx: WatchCtx, waiterId: string) {
  return serial(cx, waiterId, async () => {
    if (cx.sc.shuttingDown) return
    const tk = await readTask(cx.sc, waiterId)
    if (!tk || taskDeleted(tk)) {
      for (const set of cx.byTarget.values()) set.delete(waiterId)
      return
    }
    const st = await cx.settingsOf()
    let dirty = false
    for (const w of openWaits(tk).filter((x) => x.then === 'wake'))
      if (await judgeOne(cx, waiterId, w, st, Date.now())) dirty = true
    // 只有打勾变了才落盘（每次变化都写会让等的一方的记录跟着刷）；收口的 settle 自己写过
    if (dirty && openWaits(tk).length) await persist(cx.sc, tk)
  })
}

function poke(cx: WatchCtx, targetId: string) {
  for (const w of cx.byTarget.get(targetId) ?? []) {
    clearTimeout(cx.timers.get(w))
    const tm = setTimeout(() => {
      cx.timers.delete(w)
      void evaluate(cx, w).catch((e) => log.warn('task', '判定对话等待失败', { task: w, error: (e as Error).message }))
    }, SETTLE_DEBOUNCE_MS)
    tm.unref?.()
    cx.timers.set(w, tm)
  }
}

/** 面板启动：把盘上还在等的挂回索引，判一次 */
async function restore(cx: WatchCtx) {
  const waiters: string[] = []
  for (const tk of await cx.sc.store.list()) {
    if (taskDeleted(tk)) continue
    for (const w of openWaits(tk)) if (w.then === 'wake') indexWait(cx, tk.id, w)
    if (activeWait(tk)) waiters.push(tk.id)
  }
  for (const id of waiters)
    await evaluate(cx, id).catch((e) => log.warn('task', '恢复对话等待失败', { task: id, error: (e as Error).message }))
  if (waiters.length) log.info('task', '恢复对话等待', { count: waiters.length })
}

export function createConvWatch(
  sc: TasksScope,
  /** 测试换掉设置来源（不读数据目录） */
  opts: { settings?: () => Promise<ConvWaitSetting> } = {},
) {
  const cx: WatchCtx = {
    sc,
    settingsOf: opts.settings ?? (async () => (await getSettings()).convWait),
    byTarget: new Map(),
    inline: new Map(),
    failedSince: new Map(),
    timers: new Map(),
    locks: new Map(),
  }
  const sweep = async () => {
    for (const id of new Set([...cx.byTarget.values()].flatMap((s) => [...s]))) await evaluate(cx, id).catch(() => {})
  }
  // 登记表里的「等别的对话」一项：这个对话还挂着的叫醒类等待（wait_results 能接着在工具里等）
  sc.pending.register({
    kind: 'conv',
    open: async (taskId) => {
      const tk = await readTask(sc, taskId)
      return tk
        ? openWaits(tk).flatMap((w) => (w.then === 'wake' ? [{ id: w.id, kind: 'conv', title: waitTitle(w) }] : []))
        : []
    },
  })
  const off = onTaskChange((_old, _now, next) => poke(cx, next.id))
  let timer: ReturnType<typeof setInterval> | undefined
  void sc.ready.then(async () => {
    if (sc.shuttingDown) return
    await restore(cx).catch((e) => log.warn('task', '恢复对话等待失败', { error: (e as Error).message }))
    timer = setInterval(() => void sweep(), WATCH_SWEEP_MS)
    timer.unref?.()
  })
  return {
    register: (waiterId: string, input: Parameters<typeof register>[2], signal?: AbortSignal) =>
      register(cx, waiterId, input, signal),
    cancelOwn: (waiterId: string, id = '') => cancelOwn(cx, waiterId, id),
    cancelStopped: (waiterId: string) => cancelStopped(cx, waiterId),
    userNote,
    /** 在等这个对话的（叫醒类，按索引）：live.waitedBy */
    waitersOf: async (id: string) => {
      const out: { id: string; title: string }[] = []
      for (const w of cx.byTarget.get(id) ?? []) {
        const tk = await metaTask(sc, w)
        if (tk && !taskDeleted(tk) && openWaits(tk).some((x) => x.then === 'wake' && waitsOn(x, id)))
          out.push({ id: tk.id, title: tk.title })
      }
      return out
    },
    evaluate: (waiterId: string) => evaluate(cx, waiterId),
    sweep,
    routes: () => watchRoutes(cx),
    stop: () => {
      off()
      clearInterval(timer)
      for (const tm of cx.timers.values()) clearTimeout(tm)
    },
  }
}

export type ConvWatch = ReturnType<typeof createConvWatch>
