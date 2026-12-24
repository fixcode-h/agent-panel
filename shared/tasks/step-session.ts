// 工作流节点、子任务的 CLI 会话还接不接得上。对话自己的会话看 shared/task.ts 的 sessionChanged
import type { ModelSwitch } from '../cli-spec.ts'
import type { StepUsage } from '../schema.ts'

interface StepSessionHost {
  sessions: Record<string, string>
  steps: { id: string; session?: string; usage?: Pick<StepUsage, 'cli' | 'api'> }[]
}

/**
 * 节点要续接的会话是不是别的 CLI、或者别家供应商开的：失败后换到备用、改了三档再继续执行时就会这样。
 * 以前节点固定跟默认 CLI，几乎碰不到；现在不查就会拿着 A 家的会话去问 B 的 CLI（找不到会话），或者把 A 家的思考签名发给 B 家。
 *
 * 比对话严一点：对话里换了一家、模型同名的照旧续接，被拒了再带着文字重开（session-pick.ts 的 mixed）；节点没有这层兜底，换了一家就重开。
 * 只换模型的不算（和以前一样照旧续接）。看用过这个会话的最近一次记录：子任务接着前一个做时会话记在前一个名下（step.session），
 * 验收第 2 轮、返工借的是上一轮的会话，自己这条还没有记录，都按会话找到用过它的那条。
 * 哪条都没记（升级前开的会话）按没换算，不让老工作流继续执行时无故从头再来。
 *
 * 返回 true 时调用方要把 sessions / sessionDirs 里这一条删掉，不能只是这次不用：
 * 新的一轮没开出会话就断了的话，记录已经换成新的那家，下次会以为旧会话是它开的
 */
export function stepSessionChanged(
  task: StepSessionHost,
  sessionKey: string,
  run: { cli: string; api: string },
  modelSwitch: ModelSwitch = false,
): boolean {
  const session = task.sessions[sessionKey]
  if (!session) return false
  const used = [...task.steps].reverse().filter((s) => s.usage?.cli)
  const keyOf = (s: (typeof used)[number]) => s.session || s.id
  const last = (used.find((s) => keyOf(s) === sessionKey) ?? used.find((s) => task.sessions[keyOf(s)] === session))
    ?.usage
  if (!last) return false
  if (last.cli !== run.cli) return true
  return modelSwitch !== true && last.api !== undefined && last.api !== run.api
}
