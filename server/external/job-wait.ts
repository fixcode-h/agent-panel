/**
 * 等任务箱里的一个作业，和 panel_job 的三个动作（ADR 0114）：等到了回结果，没等到回编号和下一步怎么调。
 * 「等」和「做」分开：不等了（断线、到点、取消了 panel_job 的等待）作业照跑
 */
import { PARK_MS } from '../../shared/external/limits.ts'
import type { EndpointCallCtx } from '../plugins/mcp-endpoint/http.ts'
import { mcpText } from '../plugins/mcp-endpoint/rpc.ts'
import type { Elicit } from '../plugins/mcp-endpoint/job-box.ts'
import type { McpResult } from '../plugins/sdk.ts'
import { askedWhat } from './ask.ts'
import type { Budget } from './budget.ts'
import type { ExtJob, ExtJobBox } from './jobs.ts'
import { JOB_ACTIONS, PANEL_JOB, type JobAction } from './job-tool.ts'

/** 等结果要用的几样，一次调用一份 */
export interface Waiting {
  box: ExtJobBox
  /** 会话 id */
  owner: string
  ctx: Pick<EndpointCallCtx, 'signal' | 'elicit'>
  popup: Elicit
  budget: Budget
  /** 一次最多等多久 */
  capMs: number
}

const next = (id: string) => `用 ${PANEL_JOB}（id=${id}）接着等`

const took = (ms: number) => {
  const s = Math.max(1, Math.round(ms / 1000))
  return s < 60 ? `${s} 秒` : `${Math.floor(s / 60)} 分 ${s % 60} 秒`
}

/** 还没做完时回什么。每一种的下一步不一样 */
function stillRunning(job: ExtJob): string {
  const ran = took(Date.now() - job.startedAt)
  if (job.stopping)
    return `已经叫它停了，还没停下（开始了 ${ran}）：已经在做的那一步要等它自己做完。编号 ${job.id}：${next(job.id)}，停下以后先看现状再决定。`
  if (job.asking)
    return `做到一半要用户确认：${askedWhat(job.asking)}。编号 ${job.id}：现在就${next(job.id)}，确认窗口那时才弹得出来；${PARK_MS / 1000} 秒内不来取，按用户没同意处理。`
  const note = job.note ? `，${job.note}` : ''
  return `还在做（已经 ${ran}${note}）。编号 ${job.id}：${next(job.id)}，不要重新调 ${job.tool}。`
}

function answerOf(job: ExtJob): McpResult {
  if (job.state === 'running') return mcpText(stillRunning(job))
  if (job.state === 'done') return job.result ?? mcpText('做完了，没有返回内容')
  if (job.state === 'cancelled') return mcpText(`已经取消，没有做完：${job.note ?? ''}`, true)
  return mcpText(job.note || '出错了，没有写原因', true)
}

/**
 * 在结果前面加一句。有结构化结果时 Claude Code 只把那一份交给模型，所以那里面也要放（和 run-tool 并提醒同一个字段）。
 * 结果留在任务箱里还能再取：只改副本
 */
export function withLead(r: McpResult, lead: string): McpResult {
  const { structuredContent: sc, ...plain } = r
  const [first, ...rest] = r.content
  const content: McpResult['content'] =
    first?.type === 'text'
      ? [{ ...first, text: `${lead}\n\n${first.text}` }, ...rest]
      : [{ type: 'text', text: lead }, ...r.content]
  const tips = sc?.tips ?? []
  return {
    ...plain,
    content,
    ...(sc && Array.isArray(tips) && { structuredContent: { ...sc, tips: [lead, ...tips] } }),
  }
}

/** 等到做完、到点，或者这次调用没了 */
export async function waitJob(w: Waiting, id: string, ms = w.capMs): Promise<McpResult> {
  const signal = AbortSignal.any([w.ctx.signal, w.budget.signal])
  const job = await w.box.wait(w.owner, id, Math.min(ms, w.budget.left()), {
    signal,
    ...(w.ctx.elicit && { elicit: w.popup }),
  })
  return job ? answerOf(job) : mcpText(unknown(w, id), true)
}

// ---------- panel_job ----------

/** 叫停以后等它一小会儿：多半马上就停，省得 Agent 再来问一遍 */
const STOP_WAIT_MS = 5000
/** 取走过的还列几个：回包在路上断了时，面板这边以为交出去了 */
const TAKEN_SHOWN = 3
const LINE_MAX = 80

const STATE: Record<ExtJob['state'], string> = {
  running: '还在做',
  done: '做完了',
  failed: '出错了',
  cancelled: '取消了',
}

function lineOf(j: ExtJob): string {
  const title = j.title.replace(/\s+/g, ' ').trim()
  const what = title.length > LINE_MAX ? `${title.slice(0, LINE_MAX - 1)}…` : title
  const state = j.stopping
    ? '正在停'
    : j.asking
      ? `要用户确认：${askedWhat(j.asking)}`
      : j.result?.isError
        ? STATE.failed
        : STATE[j.state]
  const at = new Date(j.startedAt).toTimeString().slice(0, 8)
  return `- ${j.id}　${j.tool}　${at} 开始　${state}${j.state !== 'running' && j.taken ? '（结果取过）' : ''}　${what}`
}

function listed(w: Waiting): ExtJob[] {
  const mine = w.box.mine(w.owner)
  return [...mine.filter((j) => !j.taken), ...mine.filter((j) => j.taken).slice(0, TAKEN_SHOWN)]
}

function listText(w: Waiting): string {
  const list = listed(w)
  if (!list.length) return '这个会话没有在做的，也没有没取走的结果。'
  return [...list.map(lineOf), `取结果：${PANEL_JOB} id=编号`].join('\n')
}

const unknown = (w: Waiting, id: string) =>
  `没有这个编号：${id}。只认这个会话里的；面板重启过的话以前的编号都不在了，先看现状，再决定要不要重来。\n${listText(w)}`

/** 没写编号时等哪个：只有一个在做的，或者都做完了、只有一个没取 */
function theOne(w: Waiting): ExtJob | undefined {
  const mine = w.box.mine(w.owner)
  const going = mine.filter((j) => j.state === 'running')
  const left = going.length ? going : mine.filter((j) => !j.taken)
  return left.length === 1 ? left[0] : undefined
}

async function cancelJob(w: Waiting, id: string): Promise<McpResult> {
  const job = w.box.mine(w.owner).find((j) => j.id === id)
  if (!job) return mcpText(unknown(w, id), true)
  if (!w.box.cancel(w.owner, id))
    return mcpText(`不用取消，它已经结束了：${STATE[job.state]}。取结果：${PANEL_JOB} id=${id}`)
  const got = await waitJob(w, id, STOP_WAIT_MS)
  // 真的停下了就是照着要求做成了，不算出错
  if (job.state === 'cancelled') return mcpText('已经取消，停下来了。做到哪一步了先看现状。')
  return job.state === 'done' ? withLead(got, '没来得及取消，它已经做完了。结果：') : got
}

/** panel_job 的执行。用户取消它只是不等了，作业照跑 */
export async function panelJob(w: Waiting, args: Record<string, unknown>): Promise<McpResult> {
  const action = (args.action ?? 'wait') as JobAction
  if (!JOB_ACTIONS.includes(action))
    return mcpText(`${PANEL_JOB} 没有这个 action：${String(args.action)}。能用的：${JOB_ACTIONS.join('、')}`, true)
  if (action === 'list') return mcpText(listText(w))
  const id = typeof args.id === 'string' ? args.id.trim() : ''
  if (action === 'cancel') return id ? cancelJob(w, id) : mcpText(`要取消哪个？写上 id。\n${listText(w)}`, true)
  const one = id || theOne(w)?.id
  return one ? waitJob(w, one) : mcpText(`要等哪个？写上 id。\n${listText(w)}`, true)
}
