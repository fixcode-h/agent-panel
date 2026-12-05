/**
 * 方案子对话的阶段逻辑（ADR 0095）：交报告、用户的决定、改文件和收尾的关卡。前后端和演示后端共用这一份。
 * 报告的版本、勾选、自动通过沿用工作流节点确认那套（shared/flow/stage-report.ts），不另写一套。
 * 交给 Agent 的话是提示词，不翻译
 */
import {
  autoSettle,
  pendingReport,
  reportOutput,
  settleReport,
  type Picks,
  type StageReport,
  type StageReportVersion,
} from '../flow/stage-report.ts'
import { normPath } from '../bug/phase.ts'
import type { TaskDesign } from './schema.ts'
import { t } from '../i18n.ts'

export { TaskDesign, DesignStage, DesignDecision } from './schema.ts'

/** 方案数据在子对话专属的 task.child 里（Task 顶层不再加字段） */
type HasDesign = { child?: { design?: TaskDesign } }

/** 不在定稿清单里的文件：文档也要按清单核对（Bug 的 outOfPlan 放过测试和文档，这里不能放） */
const outOfDraft = (changed: string[], files: string[]) => {
  const ok = new Set(files.map(normPath))
  return [...new Set(changed.map(normPath).filter((p) => p && !ok.has(p)))]
}

/** 当前阶段交报告的那一份列表；写文件阶段没有 */
const listOf = (d: TaskDesign) => (d.stage === 'plan' ? d.plan : d.stage === 'draft' ? d.draft : undefined)

/** 方案子对话有一版报告在等用户确认 */
export const designPending = (task: HasDesign) => {
  const d = task.child?.design
  return !!d && !!pendingReport(listOf(d))
}

/** 等确认的那一版（弹窗打开它）：阶段、第几版、各版列表 */
export function designReview(task: HasDesign) {
  const d = task.child?.design
  if (!d) return undefined
  const list = listOf(d)
  if (!list?.length) return undefined
  return { stage: d.stage as 'plan' | 'draft', reports: list, pending: !!pendingReport(list) }
}

export const STAGE_TEXT: Record<TaskDesign['stage'], string> = { plan: '方案', draft: '文档定稿', write: '写文档' }

/** 阶段名给界面看（STAGE_TEXT 是交给 Agent 的话里用的，不翻译） */
export const designStageText = (s: TaskDesign['stage']) =>
  s === 'plan' ? t('方案') : s === 'draft' ? t('文档定稿') : t('写文档')

const DRAFT_ASK =
  '接下来出文档定稿（这一步只出稿、不写文件）：按项目的文档规则定好要写哪几份文件，把每份的完整正文写出来——就是落盘后的样子，不写提纲或摘要；方案里的类图和时序图原样带上（时序图都带激活条），影响架构时 ADR 也写全文。' +
  '用 submit_report 交：summary 写要写哪几份文件，files 列出这些文件的路径（相对项目根），details 按文件分节，每节标题写文件路径、下面直接写完整正文（不要再包进 ```markdown 代码块）；文档放哪、写不写 ADR 这类拿不准的列进 decisions。交完就结束这一轮，等用户确认。'

const writeAsk = (files: string[]) =>
  `用户确认了文档定稿。按定稿的最后一版把下面这些文件原样写进去，不改写、不增删内容：\n${files.map((f) => `- ${f}`).join('\n')}\n` +
  '写了 ADR 的登记索引（它要在上面的清单里，不在就先告诉用户）。写完用 submit_merge 收尾，tests 写「只改了文档」。'

/**
 * 确认后交给 Agent 的方案：结论和最终定下的决策，不带 details。
 * details 是 Agent 自己交的（它在 submit_report 里写过），再原样贴回去只会撑大消息：
 * 方案详情常有两万字，加上前后的话超过消息上限（FollowUpInput.text 20000），用户点确认后决定记下了、话却发不出去，
 * 子对话停在原地（2026-12-05 用户报「确认报告后报错」）。这里只说是第几版，让它照自己那版的 details 往下做
 */
function confirmedPlan(list: StageReportVersion[], v: StageReportVersion, picks?: Picks) {
  const brief = reportOutput({ ...v.report, details: '' }, picks)
  const n = list.indexOf(v) + 1
  return `${brief}\n\n## 方案详情\n就是你交的第 ${n} 版 submit_report 的 details，按上面最终定下的决策为准（用户改选的地方跟着改）。`
}

/** 一版报告确认通过后往下走：方案 → 文档定稿 → 写文件；返回交给 Agent 的话 */
function advance(d: TaskDesign, plan: string): string {
  if (d.stage === 'plan') {
    d.stage = 'draft'
    return `用户确认了方案，最终定下的是：\n\n${plan}\n\n${DRAFT_ASK}`
  }
  d.stage = 'write'
  return writeAsk(d.files)
}

/**
 * 交一版报告（submit_report）。files 只在文档定稿阶段要。
 * 返回给工具的话：等用户确认就叫它结束这一轮；按 next 接着问的一版没有新问题时面板直接记成通过，接着往下做
 */
export function submitDesign(
  task: HasDesign,
  report: StageReport,
  files: string[] | undefined,
  at: string,
): { ok: boolean; info: string } {
  const d = task.child?.design
  if (!d) return { ok: false, info: '这个对话不是方案子对话，不用交方案报告' }
  if (d.stage === 'write')
    return {
      ok: false,
      info: '文档定稿已经确认了：按定稿写文件，写完 submit_merge，不用再交报告。用户要改方案时会在对话里说，到时按用户的话办。',
    }
  const list = listOf(d)!
  if (pendingReport(list)) return { ok: false, info: '上一版还在等用户确认：先结束这一轮等用户回复，不要重复交。' }
  const paths = [...new Set((files ?? []).map(normPath).filter(Boolean))]
  if (d.stage === 'draft' && !paths.length)
    return { ok: false, info: '文档定稿要写 files：列出要写的每份文件路径（相对项目根），确认后只能写这些文件。' }
  list.push({ report, at })
  if (d.stage === 'draft') d.files = paths
  if (autoSettle(list))
    return { ok: true, info: `这一版没有新问题，面板按通过记下。${advance(d, confirmedPlan(list, list.at(-1)!))}` }
  return {
    ok: true,
    info: `已交给用户确认（${STAGE_TEXT[d.stage]}）：结束这一轮，等用户回复。用户的决定会作为下一条消息交给你。`,
  }
}

/**
 * 用户在审阅弹窗上的决定：确认（可能改了决策）或带着标注、意见退回。返回交给子对话的话；
 * 没有等确认的报告时返回 error（已经被别处确认掉了）
 */
export function decideDesign(
  task: HasDesign,
  c: { allow: boolean; answer?: string; picks?: Picks },
): { ok: true; message: string } | { ok: false; error: string } {
  const d = task.child?.design
  const list = d && listOf(d)
  if (!d || !list || !pendingReport(list)) return { ok: false, error: '这一版已经处理过了' }
  const stage = STAGE_TEXT[d.stage]
  const v = pendingReport(list)!
  const r = settleReport(list, { allow: c.allow, picks: c.picks })
  if (!c.allow) {
    const why = c.answer?.trim() || '（没写意见）'
    return {
      ok: true,
      message: `用户退回了这一版${stage}，意见：\n${why}\n\n按意见改好，用 submit_report 整份重交一版（已经定下的决策照样列出），交完结束这一轮等用户确认。`,
    }
  }
  const note = c.answer?.trim() ? `\n\n用户另外说：${c.answer.trim()}` : ''
  if (r.follow) return { ok: true, message: `${r.follow}${note}` }
  return { ok: true, message: `${advance(d, confirmedPlan(list, v, c.picks))}${note}` }
}

/**
 * 改文件前的关卡：写文件阶段之前一律不改项目文件（面板临时目录由调用方先排除）；写文件阶段只许写定稿里的文件。
 * 不用拦时返回空串
 */
export function designEditDeny(task: HasDesign, files: string[]): string {
  const d = task.child?.design
  if (!d || !files.length) return ''
  if (d.stage !== 'write')
    return designPending(task)
      ? `这一版${STAGE_TEXT[d.stage]}还在等用户确认：先不改文件，等用户的回复。`
      : `这是方案子对话：现在是「${STAGE_TEXT[d.stage]}」阶段，只出报告、不写文件。用 submit_report 交给用户确认，文档定稿确认后再写。`
  const extra = outOfDraft(files, d.files)
  return extra.length
    ? `${extra.join('、')} 不在用户确认的文档定稿里：只写定稿列出的文件。确实要加，先在对话里说明，请用户退回定稿重出一版。`
    : ''
}

/** 收尾（submit_merge）前的核对：定稿确认了才收，改动不超出定稿的文件。不拦返回空串 */
export function designGate(task: HasDesign, changed: string[]): string {
  const d = task.child?.design
  if (!d) return ''
  if (d.stage !== 'write')
    return `没有请求收尾：方案子对话还在「${STAGE_TEXT[d.stage]}」阶段，要等用户确认文档定稿、按定稿写好文件再收尾。`
  const extra = outOfDraft(changed, d.files)
  return extra.length ? `没有请求收尾：${extra.join('、')} 不在用户确认的文档定稿里。把它们改回去再收尾。` : ''
}
