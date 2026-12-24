/**
 * 等待的条件注册表（ADR 0099）：每种条件一条，按被等对话的「样子」（TargetView）判成立没有、等不等得到。
 * 状态只认 convState（ADR 0005）：这里不另拼「做完了没」，TargetView.state 由调用方按 taskFacts / liveOf 算好传进来。
 * 加一种条件：在 CONDITIONS 里加一条，说法写进 ./text.ts 的 condLabel；不用改等待服务
 */
import type { ConvState } from '../task.ts'
import type { ConvWait, WaitMark } from './schema.ts'

/** 判定要看的被等对话：服务端按任务记录 + 运行时状态填好（server/tasks/conv-watch.ts 的 viewOf） */
export interface TargetView {
  id: string
  title: string
  /** convState 的结论 */
  state: ConvState
  /** 是子对话（有父对话）：完成按「合回或置完成」算 */
  child: boolean
  resolved?: boolean
  /** 合回、父对话收下的时间；共用目录的收下以后又改了、还没再收的不给（见 shared/children/unaccepted.ts 的 acceptedAt） */
  mergedAt?: string
  turnDoneAt?: string
  updatedAt?: string
  /** 已请父对话收尾（wrapRequest 不是 failed） */
  wrapup?: boolean
  /** 最近一封给父对话的状态汇报的时间（Task.child.reportAt） */
  reportAt?: string
  /** 删除、归档、独立分支被删：不会再回来 */
  gone?: boolean
  /** 停下了且不会自己接着做（换人接手、核对时收口……，见 stopEnds） */
  ended?: boolean
  /** 计划里的步骤（主步骤和子步骤摊平） */
  steps?: { id: string; title: string; status: string }[]
  /** 给人看的此刻状态：「执行中，计划 3/5」 */
  actual?: string
}

export interface CondCheck {
  ok: boolean
  /** 等不到了的原因（对方删了、停下不会再回来）：只有 ok 为 false 时有 */
  never?: string
  /** 对方失败停着：先不算等不到，宽限期（设置 convWait.failGraceMin）过了还没恢复才算 */
  failedHold?: boolean
}

export interface WaitCondition {
  id: string
  /** state：看现在的样子，登记时已经成立就马上算到；event：只认登记之后发生的 */
  kind: 'state' | 'event'
  /** 只对子对话有意义（合回、请求收尾）：等顶层对话时拒绝 */
  childOnly?: boolean
  /** 等它的是被等对话的后代时会死锁：祖先名下还有在动的子对话就不可能到这个状态（见 ./graph.ts 的 ancestorDeadlock） */
  blocksAncestor?: boolean
  /** 对方失败时这个条件就等不到了（宽限期后）：完成、合回、某一步完成这类 */
  failBlocks?: boolean
  check: (v: TargetView, w: Pick<ConvWait, 'since' | 'step'>) => boolean
}

const after = (at: string | undefined, since: string) => !!at && at > since
const settled = (s: ConvState) => s !== 'running' && s !== 'waiting'

/** 计划里标题或 id 对得上的那一步：先 id 全等，再标题全等，最后标题包含 */
export function findStep(v: Pick<TargetView, 'steps'>, step: string) {
  const s = step.trim()
  if (!s || !v.steps?.length) return undefined
  return (
    v.steps.find((x) => x.id === s) ??
    v.steps.find((x) => x.title === s) ??
    v.steps.find((x) => x.title.includes(s) || s.includes(x.title))
  )
}

export const CONDITIONS: WaitCondition[] = [
  {
    id: 'done',
    kind: 'state',
    blocksAncestor: true,
    failBlocks: true,
    // 子对话的「完成」是合回或置完成（和 create_conversation 的 after 同一口径）；顶层对话按 convState
    check: (v) => (v.child ? !!(v.resolved || v.mergedAt) : v.state === 'done'),
  },
  { id: 'merged', kind: 'state', childOnly: true, blocksAncestor: true, failBlocks: true, check: (v) => !!v.mergedAt },
  {
    id: 'wrapup',
    kind: 'state',
    childOnly: true,
    blocksAncestor: true,
    failBlocks: true,
    check: (v) => !!(v.wrapup || v.mergedAt || v.resolved),
  },
  {
    id: 'turn_end',
    kind: 'event',
    // 不论结果：说完一轮、或者这一轮失败了停下（失败的一轮不一定写 turnDoneAt）
    check: (v, w) => after(v.turnDoneAt, w.since) || (v.state === 'failed' && after(v.updatedAt, w.since)),
  },
  { id: 'idle', kind: 'state', blocksAncestor: true, check: (v) => settled(v.state) },
  { id: 'needs', kind: 'state', check: (v) => v.state === 'needs' },
  { id: 'failed', kind: 'state', check: (v) => v.state === 'failed' },
  {
    id: 'step',
    kind: 'state',
    failBlocks: true,
    check: (v, w) => findStep(v, w.step)?.status === 'done',
  },
  { id: 'report', kind: 'event', check: (v, w) => after(v.reportAt, w.since) },
]

export const condOf = (id: string) => CONDITIONS.find((c) => c.id === id)

/** 一个对象的一个条件 */
export function checkCond(v: TargetView, cond: WaitCondition, w: Pick<ConvWait, 'since' | 'step'>): CondCheck {
  if (cond.check(v, w)) return { ok: true }
  if (v.gone) return { ok: false, never: v.title ? `「${v.title}」已经删除或归档` : '对方已经删除或归档' }
  if (v.ended) return { ok: false, never: `「${v.title}」已经停下，不会再接着做` }
  // 合回、完成过的子对话不会再往回走：等它「失败」「等你处理」也等不到了
  if (v.child && v.resolved && (cond.id === 'failed' || cond.id === 'needs'))
    return { ok: false, never: `「${v.title}」已经完成` }
  if (cond.failBlocks && v.state === 'failed') return { ok: false, failedHold: true }
  return { ok: false }
}

export type WaitVerdict =
  | { kind: 'met'; marks: WaitMark[] }
  | { kind: 'pending'; marks: WaitMark[]; failedHold: boolean }
  | { kind: 'never'; marks: WaitMark[]; why: string }

/**
 * 整条等待现在怎样：mode all 每个对象的每个条件都成立才算到，有一项等不到就整条等不到；
 * any 有一项成立就算到，全部等不到才算等不到。views 里缺的对象（找不到记录）算删除了
 */
export function judgeWait(
  w: Pick<ConvWait, 'targets' | 'until' | 'mode' | 'since' | 'step'>,
  views: Map<string, TargetView>,
): WaitVerdict {
  const marks: WaitMark[] = []
  const checks: CondCheck[] = []
  for (const tg of w.targets) {
    const v = views.get(tg.id) ?? { id: tg.id, title: tg.title, state: 'done' as const, child: true, gone: true }
    for (const id of w.until) {
      const cond = condOf(id)
      const c: CondCheck = cond ? checkCond(v, cond, w) : { ok: false, never: `不认识的条件 ${id}` }
      checks.push(c)
      marks.push({ target: tg.id, cond: id, ok: c.ok, actual: (v.actual ?? '').slice(0, 300) })
    }
  }
  const never = checks.find((c) => c.never)?.never
  if (w.mode === 'any') {
    if (checks.some((c) => c.ok)) return { kind: 'met', marks }
    if (checks.every((c) => c.never)) return { kind: 'never', marks, why: never ?? '' }
    return { kind: 'pending', marks, failedHold: checks.some((c) => c.failedHold) }
  }
  if (checks.every((c) => c.ok)) return { kind: 'met', marks }
  if (never) return { kind: 'never', marks, why: never }
  return { kind: 'pending', marks, failedHold: checks.some((c) => c.failedHold) }
}

/** 登记时就成立的只算状态类：事件类（turn_end、report）只认登记之后发生的，登记那一刻 since 就是现在，不会先成立 */
export const condIds = () => CONDITIONS.map((c) => c.id)
