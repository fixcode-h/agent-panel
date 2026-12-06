/**
 * 登记一条等待前的核对（ADR 0098）：认对象、认条件、查死锁、查件数，再看一眼现在是不是已经到了。
 * 不碰存储：服务端（server/tasks/conv-watch.ts）和演示后端都先调它，再各自落盘
 */
import { condOf, condIds, judgeWait, type TargetView, type WaitVerdict } from './conditions.ts'
import { ancestorDeadlock, cyclePath } from './graph.ts'
import type { ConvWaitInput } from './index.ts'
import { WAIT_CONDS_MAX, WAIT_TARGETS_MAX, type ConvWait } from './schema.ts'

/** 能等的对话：兄弟、自己的子对话、祖先（父对话、父对话的父对话） */
export interface WaitCandidate {
  rel: 'sibling' | 'child' | 'ancestor'
  view: TargetView
}

export type PreparedWait = { ok: false; info: string } | { ok: true; wait: ConvWait; verdict: WaitVerdict }

const REL_TEXT = { sibling: '兄弟', child: '子对话', ancestor: '上级' } as const
const line = (c: WaitCandidate) => `- ${c.view.id}｜${c.view.title}｜${REL_TEXT[c.rel]}｜${c.view.actual ?? ''}`

/** 按 id 全等、标题全等、标题包含的顺序认一个对象；认不准返回候选让 Agent 写 id */
export function pickTarget(q: string, all: WaitCandidate[]): { hit?: WaitCandidate; info?: string } {
  const s = q.trim()
  if (!s) return { info: 'targets 里有空的一项' }
  const byId = all.find((c) => c.view.id === s)
  if (byId) return { hit: byId }
  const exact = all.filter((c) => c.view.title === s)
  if (exact.length === 1) return { hit: exact[0] }
  const part = exact.length ? exact : all.filter((c) => c.view.title.includes(s))
  if (part.length === 1) return { hit: part[0] }
  if (!all.length) return { info: '你没有能等的对话（只能等兄弟子对话、自己的子对话和上级对话）' }
  const shown = part.length ? part : all
  return {
    info: `${part.length ? `「${s}」对上了好几个对话` : `找不到「${s}」`}，targets 写下面的 id：\n${shown
      .slice(0, 20)
      .map(line)
      .join('\n')}`,
  }
}

export function prepareWait(x: {
  waiterId: string
  input: ConvWaitInput
  candidates: WaitCandidate[]
  /** 所有在等的记录（shared/conv-watch/graph.ts 的 waitEdges） */
  edges: Map<string, string[]>
  /** 等的一方现在挂着几件（叫醒类） */
  open: number
  max: number
  defaultTimeoutMin: number
  now: string
  id: string
}): PreparedWait {
  const { input } = x
  if (x.open >= x.max)
    return {
      ok: false,
      info: `你已经挂着 ${x.open} 件等待（上限 ${x.max}）：先用 message_parent 的 wait_cancel 撤掉，或者把要等的对象并进同一条（targets 可以写几个）`,
    }
  const qs = [...new Set(input.targets.map((s) => s.trim()).filter(Boolean))]
  if (!qs.length) return { ok: false, info: 'wait.targets 是空的：写要等的对话 id 或标题' }
  if (qs.length > WAIT_TARGETS_MAX) return { ok: false, info: `一次最多等 ${WAIT_TARGETS_MAX} 个对话` }
  const hits: WaitCandidate[] = []
  for (const q of qs) {
    const r = pickTarget(q, x.candidates)
    if (!r.hit) return { ok: false, info: r.info ?? '' }
    if (r.hit.view.id === x.waiterId) return { ok: false, info: '不能等自己' }
    if (!hits.some((h) => h.view.id === r.hit!.view.id)) hits.push(r.hit)
  }
  const until = [...new Set((input.until.length ? input.until : ['done']).map((s) => s.trim()).filter(Boolean))]
  if (until.length > WAIT_CONDS_MAX) return { ok: false, info: `一次最多 ${WAIT_CONDS_MAX} 个条件` }
  const bad = until.filter((c) => !condOf(c))
  if (bad.length) return { ok: false, info: `不认识的条件 ${bad.join('、')}，until 只能写：${condIds().join(' / ')}` }
  const step = (input.step ?? '').trim()
  if (until.includes('step') && !step)
    return { ok: false, info: 'until 写了 step：wait.step 写对方计划里那一步的标题或 id' }
  for (const h of hits) {
    const top = until.filter((c) => condOf(c)?.childOnly && !h.view.child)
    if (top.length)
      return {
        ok: false,
        info: `「${h.view.title}」是顶层对话，没有 ${top.join('、')}：改等 done（完成）或 idle（停下来）`,
      }
    if (h.rel !== 'ancestor') continue
    const dead = ancestorDeadlock(until)
    if (dead.length)
      return {
        ok: false,
        info: `「${h.view.title}」是你的上级：你还没做完它就不可能 ${dead.join('、')}，这样等会一直等下去。改等 turn_end / report / step，或者有事直接用 message_parent 问它`,
      }
  }
  const cycle = cyclePath(
    x.waiterId,
    hits.map((h) => h.view.id),
    x.edges,
  )
  if (cycle) {
    const name = (id: string) => x.candidates.find((c) => c.view.id === id)?.view.title || id
    return {
      ok: false,
      info: `这样会互相等住：${cycle.map((id) => (id === x.waiterId ? '你' : `「${name(id)}」`)).join(' → ')}。换个做法，或用 message_parent（question 设为 true）请父对话协调`,
    }
  }
  const timeout = input.timeoutMin ?? x.defaultTimeoutMin
  const wait: ConvWait = {
    id: x.id,
    targets: hits.map((h) => ({ id: h.view.id, title: h.view.title })),
    until,
    step,
    mode: input.mode === 'any' ? 'any' : 'all',
    planStep: (input.planStep ?? '').trim(),
    since: x.now,
    ...(timeout > 0 ? { timeoutAt: new Date(new Date(x.now).getTime() + timeout * 60_000).toISOString() } : {}),
    reason: input.reason.slice(0, 2000),
    then: 'wake',
    by: 'agent',
    state: 'waiting',
    marks: [],
    note: '',
  }
  const verdict = judgeWait(wait, new Map(hits.map((h) => [h.view.id, h.view])))
  wait.marks = verdict.marks
  return { ok: true, wait, verdict }
}
