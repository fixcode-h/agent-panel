/**
 * wait_results：等这个对话名下没出结果的异步项（子任务、后台命令、编译、等别的对话到某状态），ADR 0103 第 3.3 节。
 * 一个等待工具：新加的异步能力只在 server/pending/registry.ts 登记来源，不再各做一个等待工具；
 * 以前的 wait_agents 是它的别名
 */
import type { HelperReport, Orchestra } from '../../shared/engine/host.ts'
import { WAIT_RESULTS_TOOL, waitedResultsText } from '../../shared/pending/text.ts'
import type { PendingWaitResult } from '../../shared/host/pending.ts'
import { jobWait } from './background-tools.ts'
import { text, type PanelTool, type ToolCallCtx } from './types.ts'

export function reportText(r: HelperReport) {
  const head = `### ${r.id}｜${r.title}（${r.status === 'done' ? '完成' : r.status === 'failed' ? '失败' : r.status === 'running' ? '执行中' : '没有执行'}）`
  return [head, r.output, r.error ? `出错：${r.error}` : ''].filter(Boolean).join('\n')
}

const NONE: PendingWaitResult = { done: [], waited: [], left: [] }

/**
 * 等一次：子任务（引擎里的）和登记表里的项（服务端的）两路一起等，哪路先出结果就带着另一路已经等到的一起返回。
 * 没有任何在等的、也没有新结果时 text 是空的（taken：以前已经交回过的子任务个数）
 */
export async function waitForResults(o: Orchestra, ids: string[], signal?: AbortSignal, ctx?: ToolCallCtx) {
  const t0 = Date.now()
  const wait = jobWait(signal, ctx)
  // 先收已经做完的子任务（不等）：有就马上交回
  const first = o.canSpawn ? await o.wait(ids, 0, signal) : { done: [], running: [], taken: 0 }
  let helpers = first
  let pending = NONE
  if (first.done.length) pending = await o.waitPending(ids, { ms: 0 })
  else {
    const cancel = new AbortController()
    const both = new AbortController()
    const stop = () => both.abort()
    let pendingWon = false
    if (signal?.aborted) stop()
    signal?.addEventListener('abort', stop)
    cancel.signal.addEventListener('abort', stop)
    const running = first.running.map((x) => x.id)
    // 没有在跑的子任务就不挂这一路：它会马上返回，把另一路也带停
    const h = running.length
      ? o.wait(running, wait.ms, both.signal).finally(() => cancel.abort())
      : Promise.resolve(first)
    // 登记表那一路出了结果或被打断才把子任务那一路带停；它不能等（等待上限是 0）时马上返回，子任务照旧等
    const p = o.waitPending(ids, { ...wait, cancel: cancel.signal, hold: running.length > 0 }).then((r) => {
      if (running.length && (r.done.length || r.stop)) {
        pendingWon = true
        cancel.abort()
      }
      return r
    })
    ;[helpers, pending] = await Promise.all([h, p])
    signal?.removeEventListener('abort', stop)
    // 被另一路带停的子任务等待不算取走结果，这时可能正好有做完的：再收一次（不等）
    if (pendingWon && !signal?.aborted) helpers = await o.wait(running, 0, signal)
  }
  const out = waitedResultsText({
    helpersDone: helpers.done.map(reportText),
    helpersRunning: helpers.running.map((x) => x.id),
    pending,
    waitedMs: Date.now() - t0,
    autoReturn: o.autoReturn,
  })
  return { text: out, taken: first.taken }
}

export const WAIT_RESULTS: PanelTool = {
  name: WAIT_RESULTS_TOOL,
  aliases: ['wait_agents'],
  // 对话和工作流节点（能派子任务的）给；子任务自己和 Chat 页一问一答没有要等的
  when: (o) => o.canSpawn || !!o.endTurn,
  waits: true,
  def: () => ({
    name: WAIT_RESULTS_TOOL,
    title: '等结果',
    // 子任务交回不限字数（用户 2026-12-25 定）。Claude Code 默认把 MCP 结果截在 25000 token，
    // 认得这个标记的版本（2.1.91 起）放宽到它的硬上限；不认的 CLI 忽略
    _meta: { 'anthropic/maxResultSizeChars': 500_000 },
    description:
      '等你名下还没出结果的事：派出的子任务、交给面板跑的后台命令和编译、挂着的「等别的对话」。一直等到有结果（或有人给你传话、用户发来消息）才返回，等待期间不占 API 名额，调一次就够，不用隔一会儿查一次；只交回上次取过之后新出的结果。做完前不要自己重复它们的工作。',
    inputSchema: {
      type: 'object',
      properties: {
        ids: {
          type: 'array',
          items: { type: 'string' },
          description: '只等这几项：子任务 id、后台命令编号、等待 id；不写等你名下全部没出结果的',
        },
      },
    },
  }),
  call: async (o, a, signal, ctx) => {
    const ids = Array.isArray(a?.ids) ? a.ids.map(String).filter((x: string) => x.trim()) : []
    const r = await waitForResults(o, ids, signal, ctx)
    if (r.text) return text(r.text)
    return text(
      r.taken
        ? `派出的 ${r.taken} 个子任务都已经交回过了，结果在前面；后台命令、编译和等别的对话也没有没出结果的。`
        : '现在没有在等的结果：没有派出的子任务，后台命令、编译和等别的对话也没有没出结果的。',
    )
  },
}
