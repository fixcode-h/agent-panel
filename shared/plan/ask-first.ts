/**
 * 停在「先问用户」：用户喊停一次运行以后，面板不能再替他往下推，后面多半就是推送、合并这种收不回来的步骤。
 * 用的是计划里现成的「等用户」（kind user 的等待，和「等你操作」同一种），挂上以后它就在存盘的计划里，
 * 面板重启、换了一份计划都还在；推不推、end_turn 收不收、每轮提示怎么写都只问 askFirst，不各自拼条件。
 * 用户在这个对话里说话、回答提问、自己暂停以后又点「继续执行」时解除（releaseAskFirst）；再接着跑那次运行时也撤掉（shared/resume-kids.ts）。
 * 面板自己开的一轮（到点、重启后自动继续）、失败后点「重试」、重启后点「全部继续」、点「审查改动」、没交到 Agent 手上的话都不算。
 * 解除只说明他开了口：可能是「继续」，也可能只问一句。Agent 照他说的动过计划以前（justHeard），面板不点名催下一步，
 * 只问一次「按他说的做」（shared/drive.ts 的 planAsk）；点「继续执行」是明确要接着做，没有这一段。
 * 放在单独的文件里：shared/plan/index.ts 到了行数上限（scripts/file-caps.json）
 */
import type { TaskMessage } from '../schema.ts'
import type { PlanItem, PlanStep, PlanWait, TaskPlan } from './schema.ts'
import type { PlanTask } from './index.ts'
import { activePlan, closeIfSettled, isSettled, rollUp, setStatus, waitingDeep } from './index.ts'
import { settleItem } from './settle.ts'
import { waitPlans } from './wait.ts'

/** 停点的 ref 固定，一项上最多一个；它是给计划用的记号，不对应「等你操作」里的某一件事 */
export const ASK_FIRST_REF = 'ask-first'

/** 是不是「先问用户」这个停点（不管还在不在等） */
export const isAskFirst = (w: Pick<PlanWait, 'kind' | 'ref'>) => w.kind === 'user' && w.ref === ASK_FIRST_REF

/** 这一项还停在「先问用户」 */
export const holdsAsk = (x: Pick<PlanItem, 'waits'>) => !!x.waits?.some((w) => isAskFirst(w) && w.state === 'waiting')

/** 一份计划里的每一项，主步骤和子步骤都算 */
const itemsOf = (p: TaskPlan): PlanItem[] => p.steps.flatMap((s) => [s, ...(s.children ?? [])])

/**
 * 计划停在「先问用户」的是哪一项；没有停点返回空。以前的计划也看：
 * 那次运行是唯一一步时计划当场就收起了，Agent 接着自己开一份新计划去推送，照样得先问
 */
export function askFirst(task: Partial<Pick<PlanTask, 'plans'>>): PlanItem | undefined {
  for (const p of [...(task.plans ?? [])].reverse()) {
    const x = itemsOf(p).find(holdsAsk)
    if (x) return x
  }
  return undefined
}

/** 用户刚在停点上回了话、Agent 还没动过计划：返回回话的时间，不是这样返回空 */
export function justHeard(task: Partial<Pick<PlanTask, 'plans'>>): string {
  const plan = task.plans?.at(-1)
  return (!plan?.doneAt && plan?.heardAt) || ''
}

/**
 * 接下来做什么要听用户的：还停着，或者他刚回了话、Agent 还没照着动计划。
 * 重启后要不要拉起来、中途催不催它跟上计划都看这个：只问了一句的，不能替他当成「继续」
 */
export const userLeads = (task: Partial<Pick<PlanTask, 'plans'>>): boolean => !!askFirst(task) || !!justHeard(task)

/** 停着的时候要 Agent 做什么（发给 Agent 的，不翻译）：每轮提示、set_plan 和 end_turn 的回包都用这一段 */
export const askFirstText = (x: Pick<PlanItem, 'title' | 'waits'>) => {
  // 临时挂在这一步上的不点名：被结束的不是它
  const own = !x.waits.some((w) => isAskFirst(w) && w.from)
  return (
    `停在「先问用户」：用户结束了${own ? `计划里的一次工作流运行，没做完（步骤「${x.title}」）` : '一次工作流运行，没做完'}。` +
    '先告诉用户做到哪、改动在哪，问接下来怎么办；用户回话之前不要接着做后面的步骤，更不要提交、推送、合并。'
  )
}

/** 用户刚回了话时要 Agent 做什么（发给 Agent 的，不翻译）：每轮提示、提醒、自动接着跑的说明都用这一段 */
export const HEARD_TEXT =
  '用户结束了一次工作流运行以后回了话，按他说的做：他要你接着做，就先用 set_plan 把要做的那一步标成进行中再动手（接着跑那次运行用 revise_workflow）；' +
  '他只是问一句、没说往下做，答完就停下等他，不要自己接着做后面的步骤，更不要提交、推送、合并。'

/**
 * 用户喊停了 hit 这几项在等的运行：挂上停点。挂在当前计划里等它的那一项上；
 * 那一项已经不在当前计划里（Agent 重交时删了、换了一份计划），就挂到当前计划第一个没做完的步骤上，界面上才看得到在等什么
 */
export function holdForUser(task: Pick<PlanTask, 'plans'>, hit: PlanItem[], now: string) {
  const plan = activePlan(task)
  const hold = (x: PlanItem, from?: PlanWait['from']) => {
    x.waits = [
      ...x.waits.filter((w) => !isAskFirst(w)),
      {
        kind: 'user',
        ref: ASK_FIRST_REF,
        label: '用户决定接下来怎么办',
        state: 'waiting',
        at: now,
        ...(from && { from }),
      },
    ]
  }
  const mine = plan ? itemsOf(plan).filter((x) => hit.includes(x)) : hit
  mine.forEach((x) => hold(x))
  if (mine.length || !plan || askFirst(task)) return
  const next = plan.steps.find((s) => s.status === 'running') ?? plan.steps.find((s) => !isSettled(s.status))
  if (!next) return
  hold(next, next.status as PlanWait['from'])
  setStatus(next, 'waiting', now)
}

/** 除了这一项，当前计划里还有没做完的步骤：有就停在这一项上，没有就把它收掉、计划跟着收起 */
export function moreAfter(task: Pick<PlanTask, 'plans'>, item: PlanItem): boolean {
  const open = (list: PlanItem[]) => list.some((x) => x !== item && !isSettled(x.status))
  return !!activePlan(task)?.steps.some((s) =>
    s === item || s.children.includes(item) ? open(s.children) : !isSettled(s.status),
  )
}

/** 停点解除时，停着的那一项怎么收口：等那次运行的一步按结果收；临时挂上去的放回原来的状态 */
function settleHeld(x: PlanItem, hold: PlanWait | undefined, now: string) {
  // 临时挂上去的一步原来就在等别的、停着的时候都回来了，也按结果收：不然子对话已经合回，这一步还要 Agent 再标一次
  if (hold?.from ? hold.from === 'waiting' : x.waits.length) return settleItem(x, now)
  setStatus(x, hold?.from ?? 'running', now)
  // 还没开始的一步，不留下停着时记的开工时间
  if (hold?.from === 'pending' && x.startedAt === hold.at) x.startedAt = ''
}

/**
 * 用户发话了：停点解除，停着的那一项收口（settleHeld），面板照常接着推。没有停点返回空。
 * since：只解除在这之前挂上的（回答的是停下以前就弹出来的提问，不算对这件事表了态）。
 * go：他点了「继续执行」，明确要接着做，不用再等 Agent 动计划（justHeard）。
 * 返回撤销：这句话没能交给 Agent（那一轮没开起来）时放回去，不然面板会当成用户已经同意往下做
 */
export function releaseAskFirst(
  task: Pick<PlanTask, 'plans'>,
  o: { now?: string; since?: string; go?: boolean } = {},
): (() => void) | undefined {
  const now = o.now ?? new Date().toISOString()
  const since = o.since ?? now
  const undo: (() => void)[] = []
  const keep = (x: PlanItem) => {
    const { waits, status, note, startedAt, endedAt, updatedAt } = x
    undo.push(() => Object.assign(x, { waits, status, note, startedAt, endedAt, updatedAt }))
  }
  for (const plan of waitPlans(task, 'user', ASK_FIRST_REF)) {
    const visit = (x: PlanItem, parent?: PlanStep) => {
      if (!x.waits.some((w) => isAskFirst(w) && w.state === 'waiting' && (w.at ?? '') <= since)) return
      keep(x)
      if (parent) keep(parent)
      const hold = x.waits.find(isAskFirst)
      x.waits = x.waits.filter((w) => !isAskFirst(w))
      if (x.status !== 'waiting' || x.waits.some((w) => w.state === 'waiting')) return
      settleHeld(x, hold, now)
      if (!parent) return
      rollUp(parent, now)
      // 子步骤收口以后主步骤没有别的在等了：不改回进行中的话它一直「等待中」，面板当它在等别人、再也不推
      if (parent.status === 'waiting' && !waitingDeep(parent)) setStatus(parent, 'running', now)
    }
    const before = undo.length
    const { doneAt, updatedAt } = plan
    for (const s of plan.steps) for (const c of [...s.children, s]) visit(c, c === s ? undefined : s)
    if (undo.length === before) continue
    undo.push(() => Object.assign(plan, { doneAt, updatedAt }))
    // 停着的是最后一步：收口以后整份计划就做完了
    closeIfSettled(plan, now)
    plan.updatedAt = now
  }
  const cur = activePlan(task)
  // 停点已经解除、Agent 还没动计划，他又说了一句：换成这一句的时间，按他新说的再问一次
  if (cur && (undo.length || (cur.heardAt && (o.go || since > cur.heardAt)))) {
    const { heardAt, followedAt } = cur
    undo.push(() => Object.assign(cur, { heardAt, followedAt }))
    cur.heardAt = now
    if (o.go) followed(cur, now)
  }
  // 倒着放回：同一个主步骤记过两次时，最早那次才是原样
  return undo.length ? () => undo.reverse().forEach((f) => f()) : undefined
}

/** 用户在停点上回过话以后，Agent 照着动了计划（或者他点了「继续执行」）：从这时起面板照常往下推。没在等这一下的不动 */
export function followed(plan: TaskPlan, now: string) {
  if (!plan.heardAt) return
  plan.heardAt = undefined
  plan.followedAt = now
}

/**
 * 用户撤回到 since 之前以后还留着的计划：照他的话往下做是在那以后才开始的，他说的「继续」就跟着撤掉了，
 * 记回「刚回了话」——面板不再点名催下一步，等他重新说。看的是「开始照着做」的时间，不是停点解除的时间：
 * 先问了一句、后来才说「继续」的，停点早就解除了。
 * 停点本身不挂回去：那一步 Agent 可能已经动过了。那以后才开工的退回待做：他重新说了「继续」、Agent 再标进行中才看得出来；
 * 更早就在做的不动，做到哪了还得看得出来
 */
export const unfollow = (plans: TaskPlan[], since: string): TaskPlan[] => {
  const idle = <T extends PlanItem>(x: T): T =>
    x.status === 'running' && x.startedAt >= since ? { ...x, status: 'pending', startedAt: '', endedAt: '' } : x
  // 子步骤还在做、在等结果的，主步骤跟着留在进行中
  const back = (s: PlanStep): PlanStep => {
    const children = s.children.map(idle)
    return children.some((c) => c.status === 'running' || c.status === 'waiting')
      ? { ...s, children }
      : idle({ ...s, children })
  }
  return plans.map((p) =>
    p.followedAt && p.followedAt >= since && !p.doneAt
      ? {
          ...p,
          heardAt: p.followedAt,
          followedAt: undefined,
          steps: p.steps.map(back),
        }
      : p,
  )
}

/**
 * 一条消息真的交到 Agent 手上了（插话、交给等下一句的进程、它自己取走补充）：是用户亲口说的就解除停点。
 * 放在交出去的那一刻，不放在收到的时候：排到下一轮的要是跟着这一轮的失败丢了，等于没说过。
 * 按他说话的时间算，在停下以前说的不算；新开一轮的在 server/tasks/run.ts 的 followUp 里解除，那边没开起来要放回去
 */
export function heardUser(
  task: Pick<PlanTask, 'plans'>,
  m: Pick<TaskMessage, 'role' | 'panel' | 'child' | 'peer' | 'at'>,
) {
  if (m.role === 'user' && !m.panel && !m.child && !m.peer) releaseAskFirst(task, { since: m.at })
}
