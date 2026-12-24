import { liftTaskFiles } from './lift-tasks.ts'
import { currentRun, inRun } from '../../shared/flow/index.ts'
import { settleWait } from '../../shared/plan/index.ts'
import { TaskPlan } from '../../shared/plan/schema.ts'
import { RUN_ENDED, type FlowRunPhase } from '../../shared/tasks/flow-schema.ts'
import { t } from '../../shared/i18n.ts'
import type { Migration } from './index.ts'

type Raw = Record<string, unknown>
const obj = (x: unknown): Raw => (x && typeof x === 'object' && !Array.isArray(x) ? (x as Raw) : {})
const list = (x: unknown): Raw[] => (Array.isArray(x) ? x.map(obj) : [])

/**
 * 这份记录是不是「用户点过结束流程、阶段却没跟着变」的工作流运行（以前「结束流程」只记 flowClosed）：
 * - ended：结束以后没再跑过，要改成已终止
 * - reopened：结束以后又退回到某个节点接着跑了（以前退回时不清 flowClosed），还有没跑的节点。它没有结束，只去掉过时的标记，
 *   改成终止的话用户正在做的运行就被面板替他停了
 */
export function endedRun(raw: Raw): 'ended' | 'reopened' | undefined {
  if (raw.flowClosed !== true || !raw.flowRun || typeof raw.flowRun !== 'object') return undefined
  const { phase } = raw.flowRun as { phase?: FlowRunPhase }
  if (phase === 'ready' || (phase && RUN_ENDED.includes(phase))) return undefined
  const now = currentRun({ runSeq: typeof raw.runSeq === 'number' ? raw.runSeq : undefined })
  // 点「结束流程」时没做完的节点都会标成跳过，还有没收的就是之后又退回过
  const open = list(raw.steps).some(
    (s) => inRun(String(s.id ?? ''), now) && s.status !== 'done' && s.status !== 'skipped',
  )
  return open ? 'reopened' : 'ended'
}

/** 运行记录改成已终止，和现在点「结束流程」留下的样子一致（shared/task.ts 的 closeFlow）；told 直接记上，不给父对话补发信 */
export function liftEndedRun(raw: Raw): boolean {
  const kind = endedRun(raw)
  if (!kind) return false
  if (kind === 'reopened') {
    delete raw.flowClosed // delete-ok: 任务文件的原样 JSON，去掉过时的标记
    return true
  }
  raw.flowRun = { ...obj(raw.flowRun), phase: 'cancelled', pausedBy: 'user', told: 'cancelled' }
  const at = typeof raw.updatedAt === 'string' ? raw.updatedAt : ''
  const rec = list(raw.runs).at(-1)
  if (rec && rec.status !== 'done')
    raw.runs = [...(raw.runs as unknown[]).slice(0, -1), { ...rec, status: 'stopped', endedAt: rec.endedAt || at }]
  if (Array.isArray(raw.steps))
    raw.steps = raw.steps.map((s) =>
      obj(s).status === 'skipped' && obj(s).awaitConfirm ? { ...obj(s), awaitConfirm: false } : s,
    )
  if (raw.status === 'failed' || raw.status === 'stopped') raw.status = 'done'
  return true
}

/**
 * 发起它的对话的计划：还在等它的那一步按「用户结束了这次运行」收口，后面还有没做完的就停在「先问用户」
 * （和现在用户点「结束流程」走同一个 settleWait）。早就收过口的不动。
 * 计划读不通的不改：打开对话时 task-store 有自己的修法
 */
export function liftOwnerPlan(raw: Raw, runs: string[], now = new Date().toISOString()): boolean {
  const waits = (x: Raw) =>
    list(x.waits).some((w) => w.kind === 'workflow' && w.state === 'waiting' && runs.includes(String(w.ref)))
  if (!list(raw.plans).some((p) => list(p.steps).some((s) => waits(s) || list(s.children).some(waits)))) return false
  const plans = TaskPlan.array().safeParse(raw.plans)
  if (!plans.success) return false
  let hit = 0
  for (const id of runs) hit += settleWait({ plans: plans.data }, 'workflow', id, false, now, 'stopped').length
  if (!hit) return false
  raw.plans = plans.data
  return true
}

/**
 * 以前点「结束流程」只把没做完的节点标成跳过，运行的阶段还停在进行中 / 失败：发起它的对话的计划永远在等它。
 * 那些旧记录在这里补收口。先改父对话的计划、再改运行：中途断了重跑，运行还认得出来，父对话那边收过的不会再改第二遍
 */
export const endedRuns: Migration = {
  version: 24,
  name: 'ended-runs',
  older: () => t('你结束过工作流运行、计划停下来等你决定的那一步：旧版本里会一直写着在等你，让 Agent 更新一下计划'),
  async run(ctx) {
    const runs = new Map<string, string[]>()
    await liftTaskFiles(ctx, (raw) => {
      const owner = obj(raw.flowRun).owner
      if (typeof raw.id === 'string' && typeof owner === 'string' && owner && endedRun(raw) === 'ended')
        runs.set(owner, [...(runs.get(owner) ?? []), raw.id])
      return false
    })
    const owners = await liftTaskFiles(ctx, (raw) => {
      const mine = typeof raw.id === 'string' ? runs.get(raw.id) : undefined
      return !!mine && liftOwnerPlan(raw, mine)
    })
    const n = await liftTaskFiles(ctx, liftEndedRun)
    if (n) ctx.log(`${n} 次用户结束过、阶段没跟着变的工作流运行补收了口，${owners} 个发起它的对话的计划跟着更新`)
  },
}
