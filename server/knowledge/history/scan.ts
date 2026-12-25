import { randomUUID } from 'node:crypto'
import { findPrompt, parseFound } from '../../../shared/knowledge/history/find.ts'
import { historyMaterial } from '../../../shared/knowledge/history/material.ts'
import type { HistoryTalk } from '../../../shared/knowledge/history/pick.ts'
import {
  applySort,
  itemText,
  oldFor,
  SORT_BATCH,
  sortable,
  sortPrompt,
} from '../../../shared/knowledge/history/sort.ts'
import type { HistoryItem, HistoryState } from '../../../shared/knowledge/history/types.ts'
import { writtenIndex, type Written } from '../../../shared/knowledge/history/written.ts'
import { t } from '../../../shared/i18n.ts'
import type { Project, Settings } from '../../../shared/schema.ts'
import type { AgentRun } from '../../../shared/settings.ts'
import { addMoney, type Money } from '../../../shared/spend/money.ts'
import type { Currency } from '../../../shared/spend/line.ts'
import type { JobHandle } from '../../jobs/registry.ts'
import { log } from '../../log.ts'
import { askOneshot, type OneshotResult } from '../../oneshot/index.ts'
import type { TalkSource } from '../../tasks/talks.ts'
import { missingPaths } from '../../knowledge-hits.ts'
import { isPanelSource } from '../../panel/source.ts'
import { deletedNow, readHistory, updateHistory, whileFinding } from './store.ts'

/** 同时问几个。供应商设了并发上限的（server/cli/api-slots.ts）给别的对话留一个名额 */
const PARALLEL = 3
const parallel = ({ settings, run }: ScanCtx) => {
  const max = settings.apis.find((a) => a.id === run.api)?.maxConcurrent
  return max ? Math.max(1, Math.min(PARALLEL, max - 1)) : PARALLEL
}
/** 连着这么多个没看成就停：多半是密钥、余额、网络的问题，接着发只会一直失败 */
const MAX_FAILS = 3

export interface ScanCtx {
  project: Project
  source: TalkSource
  run: AgentRun
  settings: Settings
  job: JobHandle
  signal: AbortSignal
  /** 正在做哪一步，和正在问、在排队的各有几个：全在排队时进度上写明，不然看着像卡住了 */
  now: { phase: string; asking: number; waiting: number }
}

/** 换一步，或者排队的多了少了：把现在在做什么写到进度上 */
function showPhase({ job, now }: ScanCtx) {
  const stuck = now.waiting > 0 && now.waiting === now.asking
  job.progress({ phase: stuck ? t('这家供应商的并发名额占满了，在排队') : now.phase })
}

const sumMoney = (a: Money, b: Money | undefined): Money =>
  (Object.entries(b ?? {}) as [Currency, number][]).reduce((m, [c, n]) => addMoney(m, n, c), a)

/** 问一次，花了多少马上记上：中途停了、面板重启了，钱数也对得上 */
async function ask(ctx: ScanCtx, prompt: string): Promise<OneshotResult> {
  const { project, run, settings, signal, now } = ctx
  now.asking++
  const r = await askOneshot({
    job: 'history',
    run,
    settings,
    prompt,
    project: project.id,
    signal,
    cli: { textOnly: true },
    onWait: (on) => {
      now.waiting += on ? 1 : -1
      showPhase(ctx)
    },
  }).finally(() => now.asking--)
  // 用账号登录的是按量折算出来的，算在额度里、没有真的扣钱，用量页那边已经记了
  if (r.cost && run.api) await updateHistory(project.id, (s) => ({ ...s, cost: sumMoney(s.cost, r.cost) }))
  return r
}

/** 文件后来删了、挪了的：有还在的就只留在的，一个都不在的标出来 */
async function dropGone(root: string, items: HistoryItem[]): Promise<HistoryItem[]> {
  if (!root) return items
  const missing = await missingPaths(
    root,
    items.map((i) => ({ id: i.id, paths: i.paths, kind: i.kind === 'fact' ? i.expKind : '' })),
  )
  return items.map((i) => {
    if (!missing[i.id]) return i
    const left = i.paths.filter((p) => !missing[i.id].includes(p))
    return left.length ? { ...i, paths: left } : { ...i, gone: true }
  })
}

/** 用户自己写的文件是不是一个都不在：不替他删掉写错的，标出来由他改 */
export async function allGone(root: string, i: Pick<HistoryItem, 'id' | 'paths' | 'kind' | 'expKind'>) {
  if (!root || !i.paths.length) return false
  const missing = await missingPaths(root, [{ id: i.id, paths: i.paths, kind: i.kind === 'fact' ? i.expKind : '' }])
  return missing[i.id]?.length === i.paths.length
}

/** 看一个对话。看成的那几段先存下，没看成的那一段起记下原因，下次从那里接着看；返回没看成的原因 */
async function readTalk(ctx: ScanCtx, talk: HistoryTalk, panelSource: boolean): Promise<string> {
  const { project, source, job, signal } = ctx
  const seen = (await readHistory(project.id)).convs.find((c) => c.id === talk.id)
  const tree = await source.read(talk.id, project.path)
  // 排着队的时候被删掉了：不发，也不算看过，恢复以后还能看
  if (!tree.length) return ''
  const material = historyMaterial(tree, seen?.at, talk.copied)
  let at = seen?.at ?? ''
  let error = ''
  const found: HistoryItem[] = []
  for (const [i, part] of material.parts.entries()) {
    if (deletedNow(project.id, talk.id)) return ''
    const r = await ask(
      ctx,
      findPrompt({ title: talk.title, text: part.text, part: i + 1, parts: material.parts.length, panelSource }),
    )
    if (r.stopped || signal.aborted) break
    const got = r.error
      ? { items: [], over: 0, error: r.error }
      : parseFound(r.text, { title: talk.title, words: part.words, material })
    if (got.error) {
      error = r.error ? got.error : t('模型的回答读不懂：{error}', { error: got.error })
      break
    }
    if (got.over) job.log(t('「{title}」写得太多，后面 {n} 处没收', { title: talk.title, n: got.over }))
    found.push(...got.items.map((x) => ({ ...x, id: `h${randomUUID().slice(0, 12)}` })))
    at = part.words.at(-1)!.at
  }
  if (signal.aborted && at === (seen?.at ?? '')) return ''
  // 全看成了就记到挑对话时算出来的最后一句：两边数「用户说的话」的口径差一句，这个对话就会每次都被挑出来
  if (!error && !signal.aborted) at = [at, ...talk.said.map((w) => w.at)].sort().at(-1)!
  const here = await dropGone(project.path, found)
  await updateHistory(project.id, (s) => ({
    ...s,
    convs: [
      ...s.convs.filter((c) => c.id !== talk.id),
      { id: talk.id, title: talk.title, at, ...(error && { error }) },
    ],
    items: [...s.items, ...here],
  }))
  job.log(
    error
      ? t('「{title}」没看成：{error}', { title: talk.title, error })
      : t('「{title}」找到 {n} 处', { title: talk.title, n: found.length }),
  )
  return error
}

/** 挨个看。连着失败就停，返回停下来的原因 */
async function readAll(ctx: ScanCtx, talks: HistoryTalk[]): Promise<{ done: number; error: string }> {
  const { job, signal } = ctx
  const queue = [...talks]
  /** 看成了几个、轮到过几个（含没看成的，进度条用）、连着几个没看成 */
  let done = 0
  let tried = 0
  let fails = 0
  let error = ''
  let lastWhy = ''
  ctx.now.phase = t('看以前的对话')
  job.progress({ phase: ctx.now.phase, done, total: talks.length })
  const panelSource = await isPanelSource(ctx.project.path)
  const worker = async () => {
    while (!error && !signal.aborted) {
      const talk = queue.shift()
      if (!talk) return
      // 写数据文件出错这类：当成停下的原因，等另外两路也停了再结束。直接抛出去的话那两路还在后台接着花钱
      const why = await readTalk(ctx, talk, panelSource).catch((e: Error) => {
        log.error('lessons', '从以前的对话里找：看一个对话出错', { talk: talk.id, error: e.stack ?? e.message })
        return (error ||= e.message)
      })
      if (signal.aborted) return
      fails = why ? fails + 1 : 0
      lastWhy ||= why
      if (!why) done++
      if (fails >= MAX_FAILS) error ||= why
      job.progress({ done: ++tried })
    }
  }
  await Promise.all(Array.from({ length: parallel(ctx) }, worker))
  // 一共就一两个、全没看成的，凑不够连着三个，也得说清楚原因
  if (!done && !signal.aborted) error ||= lastWhy
  return { done, error }
}

/** 把没整理过的分批合并、和写着的规矩对一遍；返回没做成的原因 */
async function sortAll(ctx: ScanCtx, written: () => Promise<Written[]>): Promise<string> {
  const { project, job, signal } = ctx
  // 只管那一次的不参加合并，直接算整理过
  let state = await updateHistory(project.id, (s) => ({
    ...s,
    items: s.items.map((i) => (i.sorted || sortable(i) ? i : { ...i, sorted: true })),
  }))
  const waiting = (s: HistoryState) => s.items.filter((i) => !i.sorted)
  if (!waiting(state).length) return ''
  ctx.now.phase = t('合并重复的、对照已有的规则')
  job.progress({ phase: ctx.now.phase, done: undefined, total: undefined })
  const like = writtenIndex(await written())
  while (waiting(state).length && !signal.aborted) {
    const fresh = waiting(state).slice(0, SORT_BATCH)
    const input = {
      fresh,
      old: oldFor(
        fresh,
        state.items.filter((i) => i.sorted && sortable(i)),
      ),
      written: new Map(fresh.map((i) => [i.id, like(itemText(i))])),
    }
    const r = await ask(ctx, sortPrompt(input))
    if (r.stopped || signal.aborted) return ''
    const got = r.error ? { items: [], error: r.error } : applySort(r.text, input)
    if (got.error) return r.error ? got.error : t('模型的回答读不懂：{error}', { error: got.error })
    const mine = new Set([...input.fresh, ...input.old].map((i) => i.id))
    state = await updateHistory(project.id, (s) => ({
      ...s,
      items: [...s.items.filter((i) => !mine.has(i.id)), ...got.items],
    }))
  }
  return ''
}

/** 找一次：看对话、整理、记下这次的结果。失败、取消都写进状态，由页面显示，不自己重来 */
export async function scanHistory(
  o: Omit<ScanCtx, 'now'>,
  talks: HistoryTalk[],
  by: string,
  written: () => Promise<Written[]>,
) {
  const ctx: ScanCtx = { ...o, now: { phase: '', asking: 0, waiting: 0 } }
  const { project, job, signal } = ctx
  const before = (await readHistory(project.id)).items.length
  const last = { at: new Date().toISOString(), by, total: talks.length }
  const { read, sortError } = await whileFinding(project.id, async () => {
    const read = talks.length ? await readAll(ctx, talks) : { done: 0, error: '' }
    // 停了就不再问模型：取消是用户不想再花钱，失败的再问也是失败。已经找到的留着，页面上给「再合并一次」
    return { read, sortError: signal.aborted || read.error ? '' : await sortAll(ctx, written) }
  })
  const stop = signal.aborted ? ('canceled' as const) : read.error ? ('failed' as const) : undefined
  const error = read.error || sortError
  const state = await updateHistory(project.id, (s) => ({
    ...s,
    last: { ...last, done: read.done, ...(stop && { stop }), ...(error && { error }) },
  }))
  if (error) log.warn('lessons', '从以前的对话里找：没做完', { project: project.id, error })
  if (stop === 'canceled') job.end('canceled')
  else if (error) job.end(false, error)
  else job.end(true, t('看了 {n} 个对话，新找到 {m} 处', { n: read.done, m: Math.max(0, state.items.length - before) }))
}
