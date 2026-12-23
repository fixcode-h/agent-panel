import type { PlanStep, TaskStep } from '../schema.ts'
import type { WrapOwed } from '../children/wrap-owed.ts'
import { mustIds, verdictOf } from '../submitted.ts'
import { type AfterReview, codeReviews, fileNames, unreviewed } from './since.ts'

/**
 * 评审门禁：子对话合回父对话分支之前，必须
 * 1) 计划里有一条标了 review 的评审步骤（执行角色会把它单独写进计划，用户能在计划面板上看到）；
 * 2) 那一步已经完成（派评审时标等待中，拿回结论后标完成）；
 * 3) 评审子任务真的跑过、写了结论；
 * 4) 结论是通过且没有列高级 / 中级，或者执行角色对最近一次评审的每条高级、中级都写了自己的处置（review_triage）。
 *
 * 第 4 条是 ADR 0009 的核心：评审只出意见，采不采纳由执行角色核实之后决定，门禁不要求「评审说通过」。
 * 以前门禁只认评审的「通过」，执行角色又被要求「不要自己把 🛑 判成不重要」，于是每轮复看都换个角度挑出新的 🛑，
 * 执行逐条打补丁再复看，收尾阶段一直循环。现在门禁只保证每条高级、中级都被看过、有结论和理由，
 * 处置连同收尾请求一起交给父对话（合并就是验收），驳回得没道理的由父对话打回。
 *
 * 评审之后有没有再改文件（shared/review/since.ts）决定要不要再评：没再改就不用，换了新计划也一样（前两条不再查）；
 * 又改了要接着上次评审看这部分，或者只改了注释、文档、配置值时写明免评原因。接不上上次评审的（留底清掉了）整份再看一次。
 *
 * 前两条读计划（PlanStep.review），后两条读 steps 里 slot 为 sub 的评审子任务——
 * 评审就是一次普通的 spawn_agents，结论写在它的输出里：不另存状态，也不另造一套和现有工具并行的机制。
 */
/**
 * 显式放行：评审没过（没派过、没写结论、列了必须处置项）而用户明确要求「已知问题也合并」时，
 * 子对话在 submit_merge 里带 review_override，门禁放行并把记录写在任务上。
 * 它不是静默开关：来源只能是用户或父对话，理由有字数下限，时间由面板记，记录跟着收尾消息交给父对话。
 */
export const OVERRIDE_BY = { user: '用户', parent: '父对话' } as const
export type OverrideBy = keyof typeof OVERRIDE_BY

/** submit_merge 传进来的放行请求（谁、为什么）；at 由面板在接收时写，不由调用方自报 */
export interface ReviewOverride {
  by: OverrideBy
  reason: string
}

/** 绕过了什么：原本拦住的那条门禁原因，和放行记录一起留在任务上 */
export interface ReviewOverrideNote extends ReviewOverride {
  at: string
  blocked: string
}

/** 没过：info 说差什么（一两句），how 是怎么做的长说明，then 是这一步做完才查得了的下一步 */
export type ReviewGate = { ok: true; bypass?: Omit<ReviewOverrideNote, 'at'> } | ({ ok: false } & WrapOwed)

/** 放行理由短于这个字数就当没说：要写清带着什么问题合并，父对话合并时要看 */
const MIN_OVERRIDE_REASON = 12

/** 理由太短、来源认不出时的拒绝信息：说清差什么，别让它以为已经放行了 */
export function overrideRejectReason(o: ReviewOverride): string {
  return `review_override 的理由太短（${o.reason.trim().length} 字，至少 ${MIN_OVERRIDE_REASON} 字）。写清用户为什么要求在评审没过时合并、带着的是哪个问题，父对话合并前要看它。`
}

/** 从工具参数里取放行请求：来源认不出当没传（reason 的字数下限在 reviewGate 里判，失败要说清） */
export function overrideInput(raw: unknown): ReviewOverride | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const by = String((raw as Record<string, unknown>).by ?? '').trim()
  const reason = String((raw as Record<string, unknown>).reason ?? '').trim()
  // 用 hasOwn：`in` 会沿原型链，'toString' 这种名字也能通过，记下来的来源就不存在了
  if (!Object.hasOwn(OVERRIDE_BY, by) || !reason) return undefined
  return { by: by as OverrideBy, reason }
}

/**
 * 执行角色对一条高级 / 中级意见的处置：fix 核实是真问题并已改；reject 核实不成立；defer 是真问题但这次不改（记已知问题）。
 * skip 不是对意见的处置，是评审之后又改过的文件不用再评的说明（只改了注释、文档、配置值），一个文件一条
 */
export interface TriageItem {
  /** 评审意见的编号（R1、R2…）；评审没编号时写意见的原话摘要；skip 写文件路径 */
  id: string
  decision: 'fix' | 'reject' | 'defer' | 'skip'
  /** 为什么这么处置：怎么核实的（读了哪段代码、跑了什么）、改法或驳回的反例、不改的影响面 */
  reason: string
}

export const TRIAGE_DECISIONS: Record<TriageItem['decision'], string> = {
  fix: '已修',
  reject: '不采纳',
  defer: '留作已知问题',
  skip: '没再评（评审之后改的）',
}

/** 理由短于这个字数就当没写：「同意」「不改」这种一两个字的处置说明不了怎么核实的 */
const MIN_REASON = 8

/** 怎么派评审：拒绝时连这段一起给子对话，它照着做就能过 */
export const REVIEW_TIP = [
  '收尾前先派一次「评审」（spawn_agents 的 agent 写「评审」），并在计划里单独列出「评审本次改动」这一步（标 review: true）：',
  '- 派评审时把这一步标成等待中，拿回结论后标完成；',
  '- 改动由面板附进评审的提示词，instructions 里写清：这次的需求和验收标准（附用户原话，评审要对照它标出超出需求的改动）、父对话划的范围、改到的模块和对应的模块文档路径、已经跑过的检查（命令 + 结果）；',
  '- 评审用 submit_verdict 工具交结论（verdict 写 pass / fail），高级和中级的意见列进 blockers 并标 must: true（带 R1、R2 这样的编号）；面板门禁只认这个工具，不看评审回复里写了什么。',
  '拿回意见后逐条自己核实再决定修不修（评审的意见是线索，不是结论）；改了代码就用 spawn_agents 的 resume 接着上一次评审的会话复看，面板只附增量。最后跑完整测试，调用 submit_merge 时在 review_triage 里写清最近一次评审每条高级、中级的处置。',
].join('\n')

/** 被拦下时一起给出放行通道：只有用户明确要求才能走，理由和记录都会带给父对话 */
export const OVERRIDE_TIP =
  '确实要现在合并（用户明确要求「已知问题也合并」）时，在 submit_merge 里传 review_override: { by: "user" 或 "parent", reason }；by 写 "user" 时先调用面板工具 request_override（gate 填 "review-gate"）请用户在卡片上放行，用户点了同意才算数（ADR 0070）：面板把放行记录（谁、什么时候、为什么、原本拦住什么）写在任务上并带给父对话。不要自己判断「问题不大」就放行——理由要写清带着什么问题合并，不是用来走流程的。'

/** 计划里还没有标 review 的步骤 */
const NO_STEP =
  '计划里缺少评审步骤：用 set_plan 单独列一条主步骤，标题写清是评审，并标 review: true（放在别的步骤的子步骤里不算，用户要在计划面板上看到这一步）。'

/** 评审交结论之前没法查的那一步 */
const AFTER_VERDICT = '评审列的高级、中级意见有没有在 review_triage 里逐条写处置'

/** 逐条处置怎么写 */
const TRIAGE_HOW =
  '对每条高级、中级先自己核实（读它指的代码、按它的推导或反例推一遍），再在 review_triage 里写处置：fix（真问题、在这次范围里、已改并验证）、reject（核实不成立，写出反例或代码依据）、defer（真问题但在范围外 / 只在构造的极端数据上成立 / 代价大于收益，写影响面，交接时列为已知问题）。不要评审说什么就改什么，也不要不核实就驳回。'

/** 只改了注释这类不用再评的，怎么写明 */
const SKIP_HOW =
  '只改了注释、文档或配置值的文件，命令生成的产物（测试报告、日志），可以不再评：在 review_triage 里一个文件写一条（id 写路径、decision 写 skip、reason 写改了什么、为什么不影响行为），原因会交给父对话。改了逻辑的不管多少行都要看，不能写 skip。'

export function reviewGate(
  steps: TaskStep[],
  isReviewer: (agentId: string) => boolean,
  planSteps: PlanStep[] = [],
  triage: TriageItem[] = [],
  override?: ReviewOverride,
  /** 上次评审之后又改了什么；不给就是没评过，或者旧记录没有快照，照原来的规则看整份 */
  after?: AfterReview,
): ReviewGate {
  // 计划里那一步和评审子任务各查各的：两样都差时一次说全，不用标完步骤再被告知还没派评审
  const plan = after ? planOwedAfter(planSteps, after, triage) : planOwed(planSteps)
  const review = after ? changedOwed(steps, isReviewer, triage, after) : reviewOwed(steps, isReviewer, triage)
  if (!plan && !review) return { ok: true }
  const text = [plan, review?.text].filter(Boolean).join('')
  // 本来就能过时不记放行：记录只对应「这次确实绕过了门禁」
  if (!override) {
    // 计划里连评审步骤都没有的，把整套怎么派评审一起给
    const how = review?.how ?? (planSteps.some((s) => s.review) ? '' : REVIEW_TIP)
    return { ok: false, text, how: [how, OVERRIDE_TIP].filter(Boolean).join('\n\n'), then: review?.then }
  }
  if (override.reason.trim().length < MIN_OVERRIDE_REASON) return { ok: false, text: overrideRejectReason(override) }
  // blocked 是留给放行记录的一句话「原本拦住什么」
  return { ok: true, bypass: { by: override.by, reason: override.reason.trim(), blocked: text.slice(0, 200) } }
}

/** 计划里的评审步骤差什么：没列、没标完成。不止一步时要全部完成：只看第一条会把「第一份已完成、第二份还在等」当成做完了 */
function planOwed(planSteps: PlanStep[]): string {
  const planned = planSteps.filter((s) => s.review)
  if (!planned.length) return NO_STEP
  const open = planned.find((s) => s.status !== 'done')
  return open
    ? `计划里的评审步骤「${open.title}」还没完成（现在是「${open.status}」）：等评审给出结论、你逐条核实处理完，再把这一步标完成。`
    : ''
}

/**
 * 知道评审之后改没改时，计划这边还差什么：没再改的不看计划（新计划里开着的评审步骤由面板标完成），
 * 但从来没在计划里列过评审的照样要列；又改了的，进行中的计划里要有一条评审步骤，用户才看得到还差这一步
 */
function planOwedAfter(planSteps: PlanStep[], after: AfterReview, triage: TriageItem[]): string {
  const listed = planSteps.some((s) => s.review)
  return listed || (after.planned && !after.lost && !unreviewed(after.files, triage).length) ? '' : NO_STEP
}

/** 评审过、之后又改了：接着那次评审只看增量；没再改（或写明了免评原因）就只剩处置要核对 */
function changedOwed(
  steps: TaskStep[],
  isReviewer: (agentId: string) => boolean,
  triage: TriageItem[],
  after: AfterReview,
): WrapOwed | undefined {
  const last = codeReviews(steps, isReviewer).at(-1)
  const { base } = after
  const open = last && (last.status === 'running' || last.status === 'pending')
  // 和上次评审同时派的另一份没跑完、没交结论：两份各看各的部分，跑完的那份代替不了它
  const beside = last && last !== base && !!base.endedAt && last.startedAt < base.endedAt
  if (open || beside) return reviewOwed(steps, isReviewer, triage)
  const files = unreviewed(after.files, triage)
  if (!after.lost && !files.length) return triageOwed(base, triage)
  const failed = last && last.id !== base.id ? `（后来派的「${last.title}」没有交结论，不算看过）` : ''
  const ids = mustIds(base)
  // 上次留下的意见一起交代清楚，复看才知道哪些该确认
  const prior = [
    verdictOf(base) === 'fail' ? '上次的结论是不通过，' : '',
    ids.length ? `要处置的 ${ids.join('、')} 各是怎么处置的；` : '',
  ].join('')
  if (after.lost)
    return {
      text: `最近一次评审「${base.title}」之后又改了什么说不清：${after.lost}。这次要整份再看一次${failed}。`,
      how: `用 spawn_agents 的 resume 写 "${base.id}" 接着上次评审（面板说接不上那个会话时重新派一次），instructions 写清${prior}那之后你又改了什么。面板会附上全部改动。计划里的评审步骤派的时候标等待中，拿回结论再标完成。`,
      then: AFTER_VERDICT,
    }
  return {
    text: `最近一次评审「${base.title}」之后又改了 ${files.length} 个文件，这部分没有评过${failed}：${fileNames(files, 20)}。`,
    how: `接着上次评审只看这部分：spawn_agents 的 resume 写 "${base.id}"，instructions 写清${prior}这几处改了什么、为什么改。改动文件和差异由面板附上（看不到增量的几个文件附整份），看过的不用重评；面板说接不上那个会话时再重新派一次完整的。计划里的评审步骤派的时候标等待中，拿回结论再标完成。\n${SKIP_HOW}`,
    then: AFTER_VERDICT,
  }
}

/** 评审本身差什么：没派过、没跑完、没交结论、意见没逐条处置。放行参数在 reviewGate 里处理，这里不看 */
function reviewOwed(
  steps: TaskStep[],
  isReviewer: (agentId: string) => boolean,
  triage: TriageItem[],
): WrapOwed | undefined {
  const last = codeReviews(steps, isReviewer).at(-1)
  if (!last) return { text: '还没有真的派过「评审」。', how: REVIEW_TIP, then: AFTER_VERDICT }
  if (last.status !== 'done') {
    const why = last.status === 'running' || last.status === 'pending' ? '还没跑完' : '没有正常结束'
    return {
      text: `最近一次评审「${last.title}」${why}：等它给出结论；它失败或被你停掉时重新派一次。`,
      then: AFTER_VERDICT,
    }
  }
  // 结论和必须处置的意见只认评审用 submit_verdict 交的（ADR 0041 第 16 节），不看它回复里写了什么字
  const verdict = verdictOf(last)
  if (!verdict)
    return {
      text: `最近一次评审「${last.title}」没有用 submit_verdict 交结论：重新派一次评审（resume 写它的 id），让它交结论。`,
      then: AFTER_VERDICT,
    }
  return triageOwed(last, triage)
}

/** 评审列了高级 / 中级（通过也可能带着）：执行角色要对每条写下自己的处置，缺的、理由太短的一起列出来 */
function triageOwed(last: TaskStep, triage: TriageItem[]): WrapOwed | undefined {
  const ids = mustIds(last)
  const failed = verdictOf(last) === 'fail'
  // 没有要处置的意见时，多写的处置不挑它长短；免评说明任何时候都要写清
  const short = triage.filter(
    (x) => (failed || ids.length > 0 || x.decision === 'skip') && x.reason.trim().length < MIN_REASON,
  )
  // 免评说明（skip）不是对意见的处置：写给 R1 也不算
  const valid = triage.filter((x) => x.id.trim() && x.decision in TRIAGE_DECISIONS && x.decision !== 'skip')
  const thin = short.length
    ? `review_triage 里 ${short.map((x) => x.id).join('、')} 的理由太短：写清你怎么核实的、为什么这么处置。`
    : ''
  const done = new Set(valid.map((x) => x.id.trim().toUpperCase()))
  const missing = ids.filter((id) => !done.has(id.toUpperCase()))
  const why = ids.length
    ? missing.length &&
      `最近一次评审「${last.title}」${failed ? '的结论是不通过，' : '交了通过但'}要处置的意见里 ${missing.join('、')} 还没有处置。`
    : failed &&
      !valid.length &&
      `最近一次评审「${last.title}」的结论是不通过，你还没写处置（评审没给编号，id 写那条意见的原话摘要）。`
  if (!why && !thin) return undefined
  return { text: [why, thin].filter(Boolean).join(''), how: why ? TRIAGE_HOW : undefined }
}

/** 放行记录写成给父对话和交接摘要看的几行 */
export function overrideText(n: ReviewOverrideNote) {
  const who = OVERRIDE_BY[n.by] ?? n.by
  return `- 谁放行：${who}\n- 什么时候：${n.at}\n- 为什么：${n.reason}\n- 原本拦住的是：${n.blocked}`
}

/** 处置写成给父对话和交接摘要看的几行 */
export function triageText(triage: TriageItem[]) {
  return triage.map((x) => `- ${x.id}：${TRIAGE_DECISIONS[x.decision] ?? x.decision}。${x.reason.trim()}`).join('\n')
}

/** 工具参数里的处置：模型传什么都可能，认不出的项丢掉 */
export function triageInput(raw: unknown): TriageItem[] {
  if (!Array.isArray(raw)) return []
  return raw
    .filter((x): x is Record<string, unknown> => !!x && typeof x === 'object')
    .map((x) => ({
      id: String(x.id ?? '').trim(),
      decision: String(x.decision ?? '').trim() as TriageItem['decision'],
      reason: String(x.reason ?? ''),
    }))
    .filter((x) => x.id && x.decision in TRIAGE_DECISIONS)
}
