/**
 * 对话之间的等待的入口（ADR 0099）：message_parent 的 wait / wait_cancel、停止时撤掉、用户插话的提醒、等待条按钮的路由。
 * 盯变化和叫醒在 ./conv-watch.ts
 */
import { randomUUID } from 'node:crypto'
import { Hono } from 'hono'
import { z } from 'zod'
import {
  activeWait,
  openWaits,
  pushWait,
  wakeLetter,
  type ConvWaitInput,
  type WaitState,
} from '../../shared/conv-watch/index.ts'
import { waitEdges } from '../../shared/conv-watch/graph.ts'
import { prepareWait, type WaitCandidate } from '../../shared/conv-watch/register.ts'
import { waitTitle } from '../../shared/conv-watch/text.ts'
import { targetView } from '../../shared/conv-watch/view.ts'
import { convWaitContract } from '../../shared/api-contract/conv-watch.ts'
import { t, inLang } from '../../shared/i18n.ts'
import { bindWait } from '../../shared/plan/index.ts'
import type { Task } from '../../shared/schema.ts'
import { taskDeleted } from '../../shared/task.ts'
import { log } from '../log.ts'
import { countedChildren } from './children/unaccepted.ts'
import { evaluate, indexWait, metInfo, persist, serial, settle, type Ended, type WatchCtx } from './conv-watch.ts'
import { currentTask, freshTask, readTask } from './read.ts'

/** 能等的对话：兄弟、自己的子对话、祖先 */
async function candidates(cx: WatchCtx, waiter: Task): Promise<WaitCandidate[]> {
  const { sc } = cx
  const out: WaitCandidate[] = []
  const add = async (tk: Task, rel: WaitCandidate['rel']) => {
    if (tk.id === waiter.id || taskDeleted(tk) || out.some((c) => c.view.id === tk.id)) return
    const fresh = freshTask(sc, tk)
    out.push({ rel, view: targetView(fresh, (await sc.liveOf(fresh)).state) })
  }
  if (waiter.parentTaskId) for (const k of await countedChildren(sc, waiter.parentTaskId)) await add(k, 'sibling')
  for (const k of await countedChildren(sc, waiter.id)) await add(k, 'child')
  let up = waiter.parentTaskId
  for (let i = 0; up && i < 10; i++) {
    const p = await currentTask(sc, up)
    if (!p) break
    await add(p, 'ancestor')
    up = p.parentTaskId
  }
  return out
}

/** 一分钟内能等到的在工具里等到（ADR 0067 第 5 节）：等到了把结果交回，没等到返回 null */
function waitInline(cx: WatchCtx, waiterId: string, wid: string, sec: number, signal?: AbortSignal) {
  return new Promise<Ended | null>((resolve) => {
    const done = (x: Ended | null) => {
      clearTimeout(tm)
      signal?.removeEventListener('abort', onAbort)
      cx.inline.delete(wid)
      resolve(x)
    }
    const onAbort = () => done(null)
    const tm = setTimeout(() => done(null), sec * 1000)
    cx.inline.set(wid, done)
    signal?.addEventListener('abort', onAbort)
    void evaluate(cx, waiterId).catch(() => {})
  })
}

/** message_parent 的 wait：核对、登记，工具里先等 inlineSec 秒 */
export async function register(cx: WatchCtx, waiterId: string, input: ConvWaitInput, signal?: AbortSignal) {
  const { sc } = cx
  const tk = await readTask(sc, waiterId)
  if (!tk) return { ok: false, info: '找不到这个对话' }
  const st = await cx.settingsOf()
  const now = new Date().toISOString()
  const wid = `w-${randomUUID().slice(0, 8)}`
  const p = prepareWait({
    waiterId,
    input,
    candidates: await candidates(cx, tk),
    edges: waitEdges((await sc.store.list()).map((x) => freshTask(sc, x))),
    open: openWaits(tk).filter((w) => w.then === 'wake').length,
    max: st.maxPerConv,
    defaultTimeoutMin: st.timeoutMin,
    now,
    id: wid,
  })
  if (!p.ok) return p
  const w = p.wait
  if (p.verdict.kind === 'met')
    return { ok: true, info: wakeLetter(w, 'met', { info: await metInfo(sc, w) }).replace('你在等的', '你要等的') }
  if (p.verdict.kind === 'never') return { ok: false, info: `等不到：${p.verdict.why}` }
  pushWait(tk, w)
  const bound = w.planStep ? bindWait(tk, w.planStep, { kind: 'conv', ref: wid, label: waitTitle(w), at: now }) : ''
  await persist(sc, tk)
  indexWait(cx, waiterId, w)
  log.info('task', '登记对话等待', { task: waiterId, wait: wid, targets: w.targets.map((x) => x.id), until: w.until })
  const mins = w.timeoutAt ? Math.round((new Date(w.timeoutAt).getTime() - Date.now()) / 60_000) : 0
  const later = inLang(
    'zh',
    () =>
      `已登记：${waitTitle(w)}${mins ? `（${mins} 分钟后超时）` : ''}。面板盯着它的状态，到了会叫醒你。${bound ? `\n${bound}` : '\n计划里别的步骤不依赖它就接着做；都依赖它就结束这一轮，不要反复查或干等。'}`,
  )
  if (st.inlineSec <= 0 || signal?.aborted) return { ok: true, info: later }
  const r = await waitInline(cx, waiterId, wid, st.inlineSec, signal)
  if (!r) return { ok: true, info: later }
  return { ok: true, info: r.state === 'canceled' ? '这条等待已经撤掉了' : r.letter }
}

/** message_parent 的 wait_cancel：撤掉自己挂的（id 为空撤全部） */
export async function cancelOwn(cx: WatchCtx, waiterId: string, id = '') {
  const tk = await readTask(cx.sc, waiterId)
  const ws = tk ? openWaits(tk).filter((w) => w.then === 'wake' && (!id || w.id === id)) : []
  if (!ws.length) return { ok: false, info: id ? `没有在等的 ${id}` : '你没有在等的对话' }
  for (const w of ws) await serial(cx, waiterId, () => settle(cx, waiterId, w.id, 'canceled'))
  return { ok: true, info: `已撤掉：${inLang('zh', () => ws.map((w) => waitTitle(w)).join('；'))}` }
}

/** 对话被停止：它挂的叫醒类等待一起撤掉（停止就是先别干了，到了也不该叫醒它） */
export async function cancelStopped(cx: WatchCtx, waiterId: string) {
  const tk = await readTask(cx.sc, waiterId)
  if (!tk || !openWaits(tk).some((w) => w.then === 'wake')) return
  await cancelOwn(cx, waiterId).catch((e) =>
    log.warn('task', '停止时撤掉对话等待失败', { task: waiterId, error: (e as Error).message }),
  )
}

/** 用户在等待中的对话里发消息：等待不撤，消息前面带一句提醒（第 9 节第 7 条） */
export function userNote(tk: Pick<Task, 'watch'>) {
  const w = activeWait(tk)
  if (!w) return ''
  return inLang(
    'zh',
    () =>
      `【面板】你还在${waitTitle(w)}，这条消息不会撤掉等待：照用户说的做；用户让你不用等了就用 message_parent 的 wait_cancel 撤掉。`,
  )
}

/** 等待条上的三个按钮 */
export function watchRoutes(cx: WatchCtx) {
  const app = new Hono()
  app.post('/:id/watch/:wid', async (c) => {
    const id = c.req.param('id')
    const body = convWaitContract.settle.body.safeParse(await c.req.json().catch(() => null))
    if (!body.success) return cx.sc.bad(c, z.prettifyError(body.error))
    const state: WaitState = body.data.do === 'force' ? 'forced' : body.data.do === 'skip' ? 'skipped' : 'canceled'
    const ok = await serial(cx, id, () => settle(cx, id, c.req.param('wid'), state))
    if (!ok) return cx.sc.bad(c, t('这条等待已经结束了'), 409)
    return c.json(await currentTask(cx.sc, id))
  })
  return app
}
