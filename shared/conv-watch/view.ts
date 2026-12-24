/**
 * 被等对话的「样子」（TargetView）：服务端（server/tasks/conv-watch.ts）都从任务记录 + convState 得出，同一份写法
 */
import { activePlan, planProgress } from '../plan/index.ts'
import type { Task } from '../schema.ts'
import { convStateText, stopEnds, taskGone, type ConvState } from '../task.ts'
import { inLang } from '../i18n.ts'
import { acceptedAt } from '../children/unaccepted.ts'
import type { TargetView } from './conditions.ts'

type ViewTask = Pick<
  Task,
  | 'id'
  | 'title'
  | 'parentTaskId'
  | 'resolved'
  | 'mergedAt'
  | 'turnDoneAt'
  | 'updatedAt'
  | 'child'
  | 'archived'
  | 'deletedAt'
  | 'worktree'
  | 'status'
  | 'stopReason'
  | 'working'
  | 'plans'
  | 'steps'
>

export function targetView(t: ViewTask, state: ConvState): TargetView {
  // 计划步骤从新到旧摊平：同名步骤以最近一份计划为准（findStep 取第一个对上的）
  const steps = [...(t.plans ?? [])]
    .reverse()
    .flatMap((p) => p.steps.flatMap((s) => [s, ...s.children]))
    .map((x) => ({ id: x.id, title: x.title, status: x.status }))
  const plan = activePlan(t)
  const prog = plan ? planProgress(t, plan) : undefined
  // 给 Agent 和界面都看：固定中文（等待条上的「实际」也来自这里，界面另有按语言画的状态词）
  const said = t.child?.droppedAt ? '已解决：改动都撤掉了，没有交付' : ''
  const actual = inLang('zh', () => [said || convStateText(state), prog ? `计划 ${prog.done}/${prog.total}` : ''])
    .filter(Boolean)
    .join('，')
  return {
    id: t.id,
    title: t.title,
    state,
    child: !!t.parentTaskId,
    resolved: t.resolved === true,
    ...(acceptedAt(t) ? { mergedAt: t.mergedAt } : {}),
    ...(t.turnDoneAt ? { turnDoneAt: t.turnDoneAt } : {}),
    updatedAt: t.updatedAt,
    wrapup: !!t.child?.wrapRequest && t.child.wrapRequest.state !== 'failed',
    ...(t.child?.reportAt ? { reportAt: t.child.reportAt } : {}),
    gone: taskGone(t),
    ended: t.status === 'stopped' && stopEnds(t.stopReason),
    steps,
    actual,
  }
}
