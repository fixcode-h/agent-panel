import { grantNotes } from '@shared/grants/notes'
import type { TaskMessage } from '@shared/schema'

export interface StepRun {
  step: string
  user: boolean
  msgs: TaskMessage[]
}

/**
 * 工作流节点的输出分段：连续属于同一个节点的消息归成一段；执行中补发的要求自成一段，不和节点输出混在一起。
 * 不单独显示的放行记录（自动允许的、挂到工具卡片上的）先去掉：并行的节点消息交错时，它自己会成一段，
 * 画出一张只有标题的空卡片，还把另一个节点的连续输出切成两张
 */
export function stepRuns(msgs: TaskMessage[]): StepRun[] {
  const { skipped } = grantNotes(msgs)
  const out: StepRun[] = []
  for (const m of msgs) {
    if (skipped.has(m.id)) continue
    const last = out.at(-1)
    // 父对话交代的话 role 也是 user：画成「接收消息」，跟着节点输出走
    const user = m.role === 'user' && !m.peer
    if (last && last.step === m.step && last.user === user) last.msgs.push(m)
    else out.push({ step: m.step, user, msgs: [m] })
  }
  return out
}
