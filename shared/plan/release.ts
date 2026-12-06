/**
 * 别人回话 / 等的对话到了：计划里挂着这项等待的步骤退回进行中（不是标完成——这一步的编译、测试还要它自己重跑一遍才算数）。
 * 从 index.ts 拆出来（文件行数上限），index.ts 原样转出
 */
import type { PlanItem, PlanStep, PlanWait } from './schema.ts'
import type { PlanTask } from './index.ts'
import { rollUp, setStatus } from './index.ts'
import { waitPlans } from './wait.ts'

/**
 * 挂着 kind（+ ref）等待的步骤：这一项标成功，没有别的在等了就退回进行中、备注换成 note。
 * 返回放开的步骤标题；空数组表示没在等
 */
export function releaseWait(
  task: PlanTask,
  kind: PlanWait['kind'],
  ref: string | undefined,
  note: string,
  now = new Date().toISOString(),
) {
  const hit: string[] = []
  const visit = (item: PlanItem, parent?: PlanStep) => {
    const w = item.waits.find((x) => x.kind === kind && (!ref || x.ref === ref) && x.state === 'waiting')
    if (!w) return
    w.state = 'ok'
    if (item.waits.some((x) => x.state === 'waiting')) return
    setStatus(item, 'running', now)
    item.note = note
    hit.push(item.title)
    if (parent) rollUp(parent, now)
  }
  for (const plan of waitPlans(task, kind, ref)) {
    const before = hit.length
    for (const s of plan.steps) for (const c of [...s.children, s]) visit(c, c === s ? undefined : s)
    if (hit.length > before) plan.updatedAt = now
  }
  return hit
}

/** 父对话给子对话发了消息：子对话计划里在等父对话通知修复的步骤退回进行中，让它重跑验证 */
export const releaseParentWait = (task: PlanTask, now = new Date().toISOString()) =>
  releaseWait(
    task,
    'parent',
    undefined,
    '父对话已回复：按它说的确认修好了，再重跑这一步的编译 / 测试，通过后标完成',
    now,
  )
