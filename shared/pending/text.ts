/**
 * wait_results 的返回怎么拼（ADR 0103 第 3.3 节）：出了结果的给结果，没出的列出来并写清下一步怎么调。
 * 后台命令的结果带结果段的开头（界面按它收掉那一行的转圈），别的来源原样
 */
import { fmtDuration } from '../duration.ts'
import type { PendingItem, PendingWaitResult } from '../host/pending.ts'
import { bgResultHead } from '../panel-tools.ts'

export const WAIT_RESULTS_TOOL = 'wait_results'

export interface WaitedParts {
  /** 做完的子任务的汇报（已经拼好的文字） */
  helpersDone: string[]
  /** 还在执行的子任务 id */
  helpersRunning: string[]
  pending: PendingWaitResult
  waitedMs: number
  /** 做完的子任务会自动交回（对话里）：没等到时让它结束这一轮就行 */
  autoReturn: boolean
}

const names = (xs: PendingItem[]) => xs.map((x) => (x.title && x.title !== x.id ? `${x.id}（${x.title}）` : x.id))

/** 没出结果的怎么办：按提前结束的原因写下一步 */
function nextStep(p: WaitedParts, left: string) {
  const again = `调用 ${WAIT_RESULTS_TOOL} 接着等`
  const stop = p.pending.stop
  if (stop?.why === 'notice') return `${stop.note}\n还没出结果：${left}。它没问题就${again}，不用结束这一轮。`
  if (stop?.why === 'message')
    return `有新消息要你先处理（用户的话会直接交给你；没有收到就调用 read_user_notes 取）。还没出结果：${left}。处理完再${again}，或结束这一轮等结果推回。`
  // 这里不能在工具里等（等待上限是 0、CLI 已经断开）：照旧结束这一轮等推回
  if (p.waitedMs < 1000 && !p.helpersDone.length && !p.pending.done.length)
    return `还没出结果：${left}。结束这一轮回复，结果出来会${p.autoReturn ? '自动交回' : '推回'}给你，不用再查。`
  return `在工具里等了 ${fmtDuration(p.waitedMs)}，还没出结果：${left}。有人给你传话时会提前返回：先处理那条消息，再${again}，不用结束这一轮。`
}

/** 没有任何在等的、也没有新结果时返回空（调用方给「没有在等的结果」） */
export function waitedResultsText(p: WaitedParts) {
  const kindOf = new Map(p.pending.waited.map((x) => [x.id, x.kind]))
  const got = p.pending.done.map((d) => (kindOf.get(d.id) === 'background' ? `${bgResultHead(d.id)}${d.text}` : d.text))
  const left = [...p.helpersRunning, ...names(p.pending.left)]
  return [
    p.helpersDone.length ? `子任务做完 ${p.helpersDone.length} 个：\n\n${p.helpersDone.join('\n\n')}` : '',
    ...got,
    left.length ? nextStep(p, left.join('、')) : '',
  ]
    .filter(Boolean)
    .join('\n\n')
}
