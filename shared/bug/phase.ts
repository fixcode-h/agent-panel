/**
 * Bug 报告按阶段走（用户 2026-11-05 定的）：论证（加日志 → 用户复现贴日志 → 分析，可以多轮）→ 根因（用户同意或否决）
 * → 修复方案（用户确认）→ 修复 → 验证（用户复现贴日志，AI 分析没问题就收尾；用户也可以点结束跳过验证）。
 * 这里放阶段的判定、每个阶段交报告要齐的东西、能改哪些文件、用户的决定交给 AI 的话；
 * 交报告、确认、收尾核对的入口在 bug-diagnosis.ts。交给 Agent 的话是提示词，不翻译
 */
import type { BugCase, BugPhase, Diagnosis, DiagnosisNote } from './diagnosis-schema.ts'
import { t } from '../i18n.ts'
import type { Task } from '../schema.ts'
import { stripLineRef } from '../text-match/line-ref.ts'
import { pastedLog } from './log-watch.ts'
import { gapsText, selfVerified } from './self-check.ts'
import { uncheckedNote } from './unchecked.ts'

export const normPath = (p: string) => p.trim().replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\/+/, '')

/** 日志计划里的位置可能写成 `path:行号`：只取文件 */
const fileOf = (p: string) => stripLineRef(normPath(p))

/** 这一版是哪个阶段：旧数据没有 phase，根因证实了的当修复方案（以前根因和方案是一版），没证实的当论证 */
export const phaseOf = (d: Pick<Diagnosis, 'phase' | 'confirmed'>): BugPhase =>
  d.phase ?? (d.confirmed ? 'plan' : 'evidence')

const PHASES: BugPhase[] = ['evidence', 'cause', 'plan', 'fix', 'verify']

export const PHASE_TEXT: Record<BugPhase, string> = {
  evidence: '论证',
  cause: '根因',
  plan: '修复方案',
  fix: '修复',
  verify: '验证',
}

/** 第几版：旧数据没有 rev，按交报告的顺序号 */
export const revOf = (d: Pick<Diagnosis, 'rev' | 'version'>) => d.rev ?? d.version

/**
 * 新交的这一份是第几版（用户 2026-11-06 定：版本号只在方案被推翻时往上加）。
 * - 回到更早的阶段（根因被否决回到论证、验证没过回到论证或重出方案）：之前的结论不成立了，+1。
 * - 用户确认过的修复方案换成新方案（修的时候发现要改别的文件）：+1。
 * - 按用户的意见修改、论证多轮、阶段往下走（论证 → 根因 → 方案 → 修复 → 验证）：还是同一版。
 * - 用户提问、补充（没否定结论）后回到更早的阶段补证据（例如方案阶段用户要再加日志确认根因，用户 2026-11-18 提）：
 *   结论还没被推翻，只是补充，同一版的小版本（back 为真、overturned 为假）。补完推翻了结论，下一次交时照常升版。
 * 只看阶段和用户的决定，不看回复的文字
 */
export function nextRev(list: Diagnosis[], phase: BugPhase): { rev: number; overturned: boolean; back?: BugPhase } {
  const prev = list.at(-1)
  if (!prev) return { rev: 1, overturned: false }
  const from = phaseOf(prev)
  const back = PHASES.indexOf(phase) < PHASES.indexOf(from)
  const supplement = back && prev.status === 'questioned' && prev.intent === 'ask'
  const replan = phase === 'plan' && from === 'plan' && prev.status === 'approved'
  const overturned = (back && !supplement) || replan
  return { rev: revOf(prev) + (overturned ? 1 : 0), overturned, back: back ? from : undefined }
}

/** 这一份是这一版里同一阶段的第几轮（按意见改了几次、论证了几轮）：弹窗的版本下拉用来区分 */
export function roundOf(d: Diagnosis, list: Diagnosis[]): number {
  const i = list.indexOf(d)
  const before = i >= 0 ? list.slice(0, i + 1) : [...list, d]
  return before.filter((x) => revOf(x) === revOf(d) && phaseOf(x) === phaseOf(d)).length
}

/**
 * 给用户看的版本号（用户 2026-11-13 定）：用户提问、补充或不认同后它在同一版里重出的，记成小版本 N.1、N.2；
 * 按用户在对话里说的更新、顶掉还没确认的上一份的也一样（shared/bug/chat.ts）；结论被推翻（nextRev 升了大版本）才是 N+1。
 * 只数这一份之前、同一大版本里用户退回过（有 intent）或被按对话更新顶掉的几份
 */
export function verOf(d: Diagnosis, list: Diagnosis[]): string {
  const i = list.indexOf(d)
  const before = i >= 0 ? list.slice(0, i) : list
  // 按对话更新的一版顶掉了还没确认的上一份（用户 2026-11-13 定）也算小版本：上一份被取代、下一份带着对话原话
  const minor = before.filter(
    (x, j) => revOf(x) === revOf(d) && (x.intent || (x.status === 'superseded' && !!list[j + 1]?.chat?.length)),
  ).length
  return minor ? `${revOf(d)}.${minor}` : String(revOf(d))
}

/**
 * 弹窗下拉、对话里那一行的标签：ver 是第几版（含小版本）；round 是同一版号同一阶段的第几份，
 * 只有论证多轮（贴日志后再交）会大于 1，界面写「第 k 轮」区分
 */
export function labelOf(d: Diagnosis, list: Diagnosis[]): { ver: string; round: number } {
  const ver = verOf(d, list)
  const i = list.indexOf(d)
  const upto = i >= 0 ? list.slice(0, i + 1) : [...list, d]
  return { ver, round: upto.filter((x) => phaseOf(x) === phaseOf(d) && verOf(x, list) === ver).length }
}

/** 最后一版论证或根因（判断能不能往方案走） */
const lastCore = (list: Diagnosis[]) =>
  [...list].reverse().find((d) => phaseOf(d) === 'evidence' || phaseOf(d) === 'cause')

/** 不用改代码时用户怎么处理：步骤（用户 2026-12-03 定）和说明合成一段文字 */
export const noFixText = (n: NonNullable<Diagnosis['noFix']>) =>
  [...(n.steps ?? []).map((x, i) => `${i + 1}. ${x}`), n.how.trim()].filter(Boolean).join('\n')

/** 这一版结论是「不用改代码」（分析稿 B5）：只看根因那一版带没带 noFix */
export const noFixOf = (d: Pick<Diagnosis, 'noFix' | 'phase' | 'confirmed'> | undefined) =>
  d && phaseOf(d) === 'cause' && (d.noFix?.how.trim() || d.noFix?.steps?.length) ? d.noFix : undefined

/** 不用改代码的几类在界面上的说法 */
export const NOFIX_TEXT = (): Record<NonNullable<Diagnosis['noFix']>['kind'], string> => ({
  config: t('改配置'),
  data: t('处理数据'),
  design: t('本来就是这么设计的'),
  usage: t('用法不对'),
  external: t('外部依赖的问题'),
})

/** 交方案要先有用户同意的根因：最后一版论证 / 根因是用户同意了的根因；旧数据里确认过的方案也算 */
export function causeAgreed(list: Diagnosis[]): boolean {
  const core = lastCore(list)
  if (core) return phaseOf(core) === 'cause' && core.status === 'approved'
  return list.some((d) => phaseOf(d) === 'plan' && d.status === 'approved')
}

/**
 * 快速级别根因和方案合成一版（用户 2026-11-05 定：一行就能修的 Bug 不用确认三道）：这一版是修复方案，
 * 它之前没有用户同意过的根因，根因就跟着这一版一起确认。list 是全部版本（含这一版），只看它之前的
 */
export function causeInPlan(d: Diagnosis, list: Diagnosis[]): boolean {
  // 只有快速级别能合成：别的级别（含没有 phase 的旧数据）照旧是单独确认的方案
  if (phaseOf(d) !== 'plan' || d.level !== 'quick') return false
  const i = list.indexOf(d)
  return !causeAgreed(i >= 0 ? list.slice(0, i) : list)
}

/** 最后一版修复方案，且它之后没有回到论证 / 根因 */
export function lastPlan(list: Diagnosis[]): Diagnosis | undefined {
  for (let i = list.length - 1; i >= 0; i--) {
    const p = phaseOf(list[i])
    if (p === 'plan') return list[i]
    if (p === 'evidence' || p === 'cause') return undefined
  }
  return undefined
}

/** 交验证要先有用户确认、已经修完的方案 */
export const planApproved = (list: Diagnosis[]) => lastPlan(list)?.status === 'approved'

/** 最后一版方案之后交的修复（用户 2026-11-10 定：修完先交修复，用户看过代码确认了才验证）；中间隔着验证也算 */
export function lastFix(list: Diagnosis[]): Diagnosis | undefined {
  for (let i = list.length - 1; i >= 0; i--) {
    const p = phaseOf(list[i])
    if (p === 'fix') return list[i]
    if (p !== 'verify') return undefined
  }
  return undefined
}

/** 交验证要先有用户确认过的修复 */
export const fixApproved = (list: Diagnosis[]) => planApproved(list) && lastFix(list)?.status === 'approved'

/** 论证阶段加过临时日志的文件：修完要删，删的时候不算超出方案 */
export const logFilesOf = (list: Diagnosis[]) => [
  ...new Set(
    list
      .filter((d) => phaseOf(d) === 'evidence')
      .flatMap((d) => [...d.logPlan.map((l) => fileOf(l.file)), ...d.files.map(fileOf)])
      .filter(Boolean),
  ),
]

/** 日志计划里的文件和这次写的 files 合起来：同意加日志后只放行这些 */
export const evidenceFiles = (c: Pick<BugCase, 'logPlan' | 'files'>) => [
  ...new Set([...c.logPlan.map((l) => fileOf(l.file)), ...c.files.map(fileOf)].filter(Boolean)),
]

/**
 * 这次交的是哪个阶段：参数里写了就按它；没写按档案推（根因没证实是论证；证实了看有没有同意过的根因、确认过的方案）
 */
export function inputPhase(input: Record<string, unknown>, c: BugCase, list: Diagnosis[]): BugPhase {
  const p = input.phase
  if (typeof p === 'string' && (PHASES as string[]).includes(p)) return p as BugPhase
  if (!c.confirmed) return 'evidence'
  if (fixApproved(list)) return 'verify'
  if (planApproved(list)) return 'fix'
  return causeAgreed(list) ? 'plan' : 'cause'
}

/**
 * 用户点了「不修了」、之后还没在对话里说过话时给 Agent 的话：报告关闭，不交新版、不改文件。
 * 用户在这个对话里说要接着查，面板重新打开流程（shared/bug/reopen.ts），那时按流程交新报告。
 * 交报告、改文件、收尾三处共用一个说法。发给 Agent 的提示词，不翻译
 */
export const closedInfo = (v: number) =>
  `用户在第 ${v} 版点了「不修了」，这份诊断报告已经关闭：现在不交新一版，也不改文件，结束这一轮。用户之后在这个对话里说要接着查或接着修，面板会重新打开流程，那时再按流程交新的报告。`

/**
 * 不修了、但临时日志还没删完（shared/bug/cleanup.ts）：这时要它删日志，不能说「不改文件」
 * （实跑时它刚删完日志又收到「不改文件」，接着去请父对话收尾）
 */
export const cleaningInfo = (v: number) =>
  `用户在第 ${v} 版点了「不修了」，现在只删临时日志：用改文件工具把 [排查-] 日志一处一处删掉（连加日志时带进来的空行），不改别的，删完结束这一轮，面板会核对；不交报告，也不请父对话收尾。`

/** 取消后还在删临时日志（Agent 删着，或核对没过等用户决定） */
export const cleaning = (d: Pick<Diagnosis, 'status' | 'cleanup'> | undefined) =>
  d?.status === 'cancelled' && (d.cleanup?.state === 'running' || d.cleanup?.state === 'failed')

/** 取消后要删的文件：查到临时日志的文件，加上用户勾了一起删的新文件 */
export const cleanupFiles = (d: Pick<Diagnosis, 'cleanup'>) => [
  ...new Set([...(d.cleanup?.found ?? []).map((x) => x.file), ...(d.cleanup?.drop ?? [])]),
]

/** 报告关闭时的说法：清理中和已关闭分开（交报告、改文件、收尾三处共用） */
export const closedOrCleaning = (d: Pick<Diagnosis, 'status' | 'cleanup'>, v: number) =>
  cleaning(d) ? cleaningInfo(v) : closedInfo(v)

/**
 * 能改哪些文件：files 是放行的范围（还要排除 FREE_FILE 由调用方处理），deny 是不能改时给 Agent 的话。
 * 同意加日志后只放行日志计划里的文件；确认方案后放行方案里的文件，加上论证时加过日志的文件（要删临时日志）
 */
export function editScope(
  list: Diagnosis[],
  /** 不修了之后用户又让它接着做（shared/bug/reopen.ts）：新报告交上来之前不改文件，说法换成「重新交报告」 */
  reopen?: (v: number) => string,
  /** 补排查加过临时代码的文件（shared/bug/probe.ts 的 probeFiles）：和论证日志一样，修完要删，放行 */
  probed: string[] = [],
): { files: string[] } | { deny: string } {
  const d = list.at(-1)
  if (!d) return { deny: '这是用户报的 Bug：先按流程查，用 submit_diagnosis 交报告，用户同意了再改文件。' }
  const phase = phaseOf(d)
  const v = revOf(d)
  if (d.status === 'pending')
    return {
      deny: d.awaiting
        ? `第 ${v} 版的日志已经加好，在等用户复现贴日志：先不改文件，等用户的回复。`
        : `第 ${v} 版报告还在等用户确认：确认之前不改文件，先等用户的回复。`,
    }
  // 修复这一步的疑问是对代码提的：用户说得对就要改代码，方案里的文件照样放行（下面按方案算）
  if (d.status === 'questioned' && phase !== 'fix')
    return { deny: `用户对第 ${v} 版提了意见：先逐条处理、用 submit_diagnosis 改好再交，用户同意后再改文件。` }
  // 取消后删临时日志：只放行查到日志的文件（和用户勾了要删的新文件），其余照旧不改
  if (d.status === 'cancelled') return cleaning(d) ? { files: cleanupFiles(d) } : { deny: (reopen ?? closedInfo)(v) }
  if (phase === 'evidence') {
    if (d.status === 'approved') return { files: d.files }
    return {
      deny: `用户给了第 ${v} 版要的日志：先分析，再交报告（还没定论交 phase: evidence 继续论证，证实了交 phase: cause）。`,
    }
  }
  // 不用改代码：只放行删临时日志
  if (phase === 'cause' && noFixOf(d)) return { files: [...new Set([...logFilesOf(list), ...probed])] }
  if (phase === 'cause')
    return { deny: `用户同意了第 ${v} 版的根因：先交 phase: plan 的修复方案，用户确认后再改文件。` }
  const plan = lastPlan(list)
  if (!plan || plan.status !== 'approved')
    return { deny: '还没有用户确认的修复方案：先交 phase: plan，用户确认后再改文件。' }
  return { files: [...new Set([...plan.files, ...logFilesOf(list), ...probed])] }
}

/**
 * 用户在后面的阶段要回头补的时候（用户 2026-11-18 提：方案阶段想再加日志确认根因，流程却回不到论证）：
 * 回到哪一步由 Agent 按用户的话自己判断，交那一阶段的报告就是回退，面板按它走（阶段条标出回退）。论证阶段没有可回的
 */
const backHint = (phase: BugPhase, v: number) =>
  phase === 'evidence'
    ? ''
    : `\n- 用户要回头补（再加日志确认根因、重新核实某一环、换个方向查）：自己判断回到哪一步，直接交那一阶段——要加临时日志就交 phase: evidence（新的日志计划，用户同意后再加），只是根因要补证据或改写就交 phase: cause；面板按你交的阶段回退，之后照流程往下走（根因、方案要用户重新确认）。只是提问、补充时回退记成第 ${v} 版的小版本，结论被推翻才升版。`

export const KIND_TEXT: Record<DiagnosisNote['kind'], string> = {
  question: '疑问',
  change: '改方案',
  info: '补充信息',
}

const quoteOf = (n: DiagnosisNote) => (n.quote ? `「${n.quote.replace(/\s+/g, ' ').slice(0, 300)}」` : '')

/** 用户的标注逐条列出来 */
export const notesList = (notes: DiagnosisNote[]) =>
  notes.map((n) => `${n.id}. [${KIND_TEXT[n.kind]}]${quoteOf(n)}${n.comment ? `：${n.comment}` : ''}`).join('\n')

// 正式日志只对已有日志体系的模块要求（实测：纯函数库照「留下或补上正式日志」会被推着加 console.log）
const CLEANUP =
  '收尾前把 `[排查-` 前缀的临时日志全部删掉，补排查加的成对 `[排查-P… 开始]` … `[排查-P… 结束]` 整段删（面板会核对）。正式日志：改到的模块已经有日志体系的，按它的写法、级别和前缀在关键分支补上关键值（不打密钥和大段数据），下次出同类问题看日志就能定位；没有日志的模块（纯函数、工具库）不加，在 result 里写一句为什么不加。'

/** 用户的决定交给 AI 的话：没通过面板核对的一版，把没过的条目一起带回去 */
export const phaseFeedback = (d: Diagnosis): string => feedbackOf(d) + uncheckedNote(d)

/** 按这一版的阶段和用户的选择分别写 */
function feedbackOf(d: Diagnosis): string {
  const v = revOf(d)
  const phase = phaseOf(d)
  const overall = d.overall ? `\n\n用户的整体意见：${d.overall}` : ''
  // 退回时的整体意见也是要回答的一条（编号 0）：只写了整体意见、没逐条标注时，以前没有东西能核对，
  // 第 2 版回答了父对话插进来的话却写成「回答了用户的意见」（摸底报告第 2 条）
  const ask = d.overall ? `\n\n用户的整体意见（编号 0，answers 里用 id: 0 回应）：${d.overall}` : ''
  const notes = d.notes.length ? `\n\n用户的标注：\n${notesList(d.notes)}` : ''
  // 引用日志文件、写明从第几行看的那句话不是日志正文，原样交过去，不包成代码块
  const pasted = pastedLog(d.logs)
  const logs = pasted
    ? `\n\n用户贴的日志：\n\`\`\`\n${pasted}\n\`\`\``
    : d.logs.trim()
      ? `\n\n用户给的日志：${d.logs.trim()}`
      : ''
  const files = d.logFiles.length
    ? `\n\n用户给的日志文件（本机路径，用工具读，大文件按需分段读）：${d.logFiles.join('、')}`
    : ''
  if (d.status === 'questioned' && phase === 'fix')
    return `用户看了第 ${v} 版修复改的代码，提了这些意见：
${notesList(d.notes) || '（没有逐条标注，见整体意见）'}${ask}

逐条判断用户说得对不对，查清楚再动手（读代码、跑测试、看日志），不要因为用户提了就照改：
- 说得对、改了更合理：按意见改代码（只改方案里的文件；要改别的文件先重新交 phase: plan 写明为什么，面板记成第 ${v + 1} 版），answers 写 stance: adopted 和改了什么。
- 说得不对：代码不改，answers 写 stance: disagree，用事实反驳：引用代码行、测试输出、日志原文或文档，说清为什么现在这样是对的，不只说「没问题」。
- 只是没看明白：answers 写 stance: explained 解释清楚。
- 补充信息：对照改动重新判断，answers 写 stance: used，说明用在哪、要不要因此改代码。
处理完重新交 phase: fix（面板记成第 ${v} 版的小版本）：改了代码的先用 update_bug_case 把 changes 按现在的代码重记（每个改了的文件改了什么、为什么），面板会重新取 diff。用户确认修复之前不做验证、不收尾。`
  if (d.status === 'questioned' && d.intent === 'reject') {
    const back =
      phase === 'cause'
        ? `用户不认同第 ${v} 版的根因：觉得用户说得对、证据确实不完整，就回到论证，交 phase: evidence（新的日志计划，面板记成第 ${v + 1} 版）；证据其实够，就再交 phase: cause 逐条回答（面板记成第 ${v} 版的小版本）。`
        : phase === 'verify'
          ? `验证没通过：把这次修法和失败证据写进「已排除」，回到论证（phase: evidence）或重新出修复方案（phase: plan），面板记成第 ${v + 1} 版。`
          : `用户不认同第 ${v} 版（${PHASE_TEXT[phase]}）：查清后改好再交。${backHint(phase, v)}`
    return `${back}
${notesList(d.notes) || '（没有逐条标注，见整体意见）'}${ask}

answers 按编号逐条回应用户的标注（查了什么、结论、补了什么证据或改了哪一节；补充信息写 stance: used，说明用在哪、对结论有没有影响）。只处理被问到的几条：改了的小节用 update_bug_case 记，别的档案里都留着，不用重写。`
  }
  // 提问、补充（用户 2026-11-13 定）：用户没有否定结论，要它据此重新出一版给用户再评估
  if (d.status === 'questioned')
    return `用户对第 ${v} 版（${PHASE_TEXT[phase]}）提了问题、补充了信息，没有否定这版结论；据此重新出一版给用户再评估，先不要改文件：
${notesList(d.notes) || '（没有逐条标注，见整体意见）'}${ask}

- 疑问：逐条查清再回答（读代码、看日志、跑命令），不要因为用户问了就改结论；答不上来的写明还缺什么。
- 改方案：按意见改，或说明为什么不改。
- 补充信息：当成新证据，对照现在的结论重新评估：不影响结论写清为什么；影响了就按新证据改。
- 结论不变（或只是补全）：再交同一阶段 phase: ${phase}，面板记成第 ${v} 版的小版本（${v}.1、${v}.2…）；补充推翻了结论（根因不成立、方案要换）：回到更早的阶段交，面板记成第 ${v + 1} 版。${backHint(phase, v)}
answers 按编号逐条回应每一条标注（补充信息写 stance: used，说明用在哪一节、对结论有没有影响），whatChanged 写这一版改了哪几节。只处理被问到的几条：改了的小节用 update_bug_case 记，别的档案里都留着，不用重写。`
  if (d.status === 'answered') {
    if (phase === 'verify')
      return `用户按第 ${v} 版的验证步骤复现了，给了结果。只分析这一段日志，对照「看到什么算修好了」：
- 没问题：用 update_bug_case 的 result 记下验证结果，${CLEANUP}然后请父对话收尾（submit_merge）。
- 还有问题：不在这次修法上接着改，把修法和失败证据写进「已排除」，回到论证交 phase: evidence，或重新出方案交 phase: plan（面板记成第 ${v + 1} 版）。${overall}${logs}${files}`
    return `用户按第 ${v} 版的日志计划复现了，给了日志。只分析这一段（不混进以前的日志），对照「每种结果说明什么」更新假设表：
- 证据链三环齐了、根因证实：用 update_bug_case 一次记全根因要的字段（confirmed: true、证据链、每条现象怎么解释、引入点、评级），再交 phase: cause。
- 还没定论：再交一轮 phase: evidence（还是第 ${v} 版）。next 写清这一轮的日志看到了什么、为什么没能定论（路标停在哪一跳、哪些假设排除了）、新假设从哪来；把假设表更新全，再按「论证的日志一次加够」把这条新路径上的分叉和路标一次补齐，不只补一两处（logPlan、collect 每一轮都重新记）。上一轮的临时日志先留着，最后一起删。${overall}${logs}${files}`
  }
  // approved
  if (phase === 'evidence')
    return `用户同意了第 ${v} 版的日志计划，现在加日志：
- 日志计划里的每一处都加上（不挑几处先加），只在日志计划里的文件加，统一前缀 \`[排查-<主题>]\`，打出计划里写的值，不改任何逻辑。
- 加完能自己复现（跑测试、跑命令）就自己跑，分析后再交报告（还没定论交 phase: evidence，证实了交 phase: cause）。
- 自己复现不了：调用 request_logs 写清复现步骤、日志在哪、过滤条件，然后结束这一轮，等用户贴日志。${notes}${overall}`
  if (phase === 'cause' && noFixOf(d))
    return `用户同意了第 ${v} 版的结论：不用改代码（${noFixText(noFixOf(d)!).slice(0, 300)}）。
- 不要改任何代码；在回复里按这个结论一步步告诉用户怎么处理（改哪项配置、怎么处理数据、正确的用法）。
- ${CLEANUP}
- 然后请父对话收尾（submit_merge），tests 写「不用改代码，没有要跑的测试」。${notes}${overall}`
  if (phase === 'cause')
    return `用户同意了第 ${v} 版的根因。现在设计修复方案，用 update_bug_case 记全再交 phase: plan：影响面、至少两个有实质区别的修法和五项比较、选定和理由、要改的文件、验证计划；模块已有日志体系的，修改处要留哪些正式日志也写进方案。用户确认之前不改文件。${notes}${overall}`
  if (phase === 'plan')
    return `用户确认了第 ${v} 版的修复方案，按它修：
- 先写改前失败的测试（没法自动化的写成可重复的手工步骤），再按方案改。
- 只改方案里的文件：${d.files.map((f) => `\`${f}\``).join('、') || '（见方案）'}（补测试、回写文档、翻译不算）。要改别的文件，先重新交 phase: plan 写明为什么（换掉确认过的方案，面板记成第 ${v + 1} 版），等用户确认。
- 修完先用 update_bug_case 把 changes 改记成实际改了的（一个文件一项，含测试），再交 phase: fix 请用户看代码：what 写改了什么、why 写为什么这么改（这处改动怎么解决根因、为什么这样写），面板会取实际 diff 和它对上给用户看。用户确认修复之后才做验证。
- 能在现场自己验证的（编辑器、PIE 里观察或跑测试脚本、单测），自己验，每一条用 update_bug_case 的 selfChecks 记下（method 写真实流程 flow / 构造故障 inject / 直接调接口 direct / 测试脚本 script，refs 引用 quotes 里那次输出的原文）。有测试脚本的：改代码之前先跑一次（期望失败，verdict: red），修完再跑（verdict: green）。改前红、改后绿的脚本自证加上影响面都有验证记录，用户确认修复就同时算验证通过。
- 复现用例能自动跑的：交 fix 之前先用 update_bug_case 的 result 记下 commands（能在项目根直接跑的命令原文，你在这个对话里跑过、改后通过的那几条）、reproBefore / reproAfter、regressionTests。面板在这一轮结束后把 commands 在改前的代码和现在的代码上各跑一次；改前失败、改后通过的，用户确认修复就同时算验证通过，不用再单独交验证。
- 改完自测不过：不要在这次修法上接着改，把修法和失败证据写进「已排除」，回到论证重新交报告。${notes}${overall}`
  if (phase === 'fix' && d.merged)
    return `用户确认了第 ${v} 版的修复。${selfVerified(d) ? '你记的测试脚本自证改前失败、改后通过（面板从测试报告核对过），影响面也都有验证记录' : '面板在改前的代码和现在的代码上各跑了一次你写的回归测试命令：改前失败、改后通过'}，验证合在这一次确认里，不再交 phase: verify：
- 跑方案里影响面逐条的验证，用 update_bug_case 的 result 记下（impactChecks 的 area 照报告里的影响面写，附命令和本轮输出）。
- 验证时发现还要改代码：改好后重新交 phase: fix 请用户再看一次；修法本身不对：把修法和失败证据写进「已排除」，回到论证或重新出方案（面板记成第 ${v + 1} 版）。
- ${CLEANUP}然后请父对话收尾（submit_merge）。${notes}${overall}`
  if (phase === 'fix') {
    const gaps = gapsText(d)
    return `用户确认了第 ${v} 版的修复，现在验证：
- 先补齐你自己能补的：跑回归测试（确认改前失败、改后通过）和方案里影响面逐条的验证，用 update_bug_case 的 result 记下（regressionTests、impactChecks、reproBefore / reproAfter；能直接跑的回归测试命令写进 commands，面板会复核）；能在现场亲手验的（编辑器、PIE、测试脚本）记进 selfChecks。${gaps ? `面板算出的还没验到：${gaps}。` : ''}
- 剩下只有用户能补的缺口再交 phase: verify：先用 update_bug_case 重新记 collect，collect 只写缺口要用户做的（怎么到那里、做哪几步、看到什么算修好了），已经验过的不要再请用户复现；要用户先把环境准备好（进到玩法点、开 PIE）可以用 request_user_action（collect.kind: confirm，写上 until 让面板判断到没到）请他，到了再自己验。
- 验证时发现还要改代码：改好后重新交 phase: fix 请用户再看一次，不直接交验证；验证不过、修法本身不对：把修法和失败证据写进「已排除」，回到论证或重新出方案（面板记成第 ${v + 1} 版）。${notes}${overall}`
  }
  const gaps = gapsText(d)
  return `用户在第 ${v} 版点了结束，跳过验证。${gaps ? `这些没在真实流程验证过：${gaps}；收尾总结和交给父对话的结论里照实写「用户跳过补验，以下没验到：…」，不要写成验证通过。` : ''}${CLEANUP}然后请父对话收尾（submit_merge）。${notes}${overall}`
}

/** 不改方案也能顺带改的：测试、文档、翻译（修 Bug 本来就要补回归测试、回写文档） */
const FREE_FILE = /(^|\/)(tests?|__tests__|docs|locales?)\/|\.(test|spec)\.[^/]+$|\.md$/i

/** 实际改动里超出已确认范围的文件：范围里写目录（以 / 结尾）时目录下的都算 */
export function outOfPlan(changed: string[], files: string[]) {
  const plan = files.map(normPath).filter(Boolean)
  return changed
    .map(normPath)
    .filter((p) => p && !FREE_FILE.test(p))
    .filter((p) => !plan.some((f) => p === f || (f.endsWith('/') && p.startsWith(f))))
}

/**
 * 诊断流程还没走完：最新一版不是取消、也不是已确认的验证。这时报告的每一步都只能由用户确认（ADR 0045），
 * 父对话收到它的状态、给它发话时都要带上这条规矩
 */
export const diagnosisInFlow = (tk: { bug?: { diagnoses?: Diagnosis[] } }) => {
  const d = tk.bug?.diagnoses?.at(-1)
  return !!d && d.status !== 'cancelled' && !(d.status === 'approved' && phaseOf(d) === 'verify')
}

/**
 * 诊断流程轮到 Agent 接着走（交下一份报告、动手修、去验证），不是在等用户，也没走到头。
 * 子对话停下来时按它判「做完没有」：没列计划、也没改文件的诊断子对话，计划、后台命令、提问三样都不缺，
 * 根因刚确认就停下会报成「交付完了」，父对话把计划里等它的那一步标成完成、以为修好了。
 * 就地查 Bug 的顶层对话不算：没有父对话在等它交付，标题栏、侧栏也不看诊断流程
 */
export const diagnosisLeft = (
  tk: Pick<Task, 'bug'> & Partial<Pick<Task, 'resolved' | 'mergedAt' | 'parentTaskId'>>,
): boolean => {
  if (tk.bug?.kind !== 'report' || !tk.parentTaskId || tk.resolved) return false
  const d = tk.bug.diagnoses?.at(-1)
  // 合回过的算走到头；合回之后用户说又坏了、又交了新报告的，按新报告看
  if (tk.mergedAt && !(d && d.at > tk.mergedAt)) return false
  if (!d) return true
  if (d.status === 'pending' || d.status === 'cancelled') return false
  // 用户给了验证结果或点了结束就算走到头（和收尾门禁 diagnosisOwed 一致）
  if (phaseOf(d) === 'verify') return d.status === 'questioned'
  return !(d.status === 'approved' && (noFixOf(d) || (phaseOf(d) === 'fix' && d.merged)))
}

/**
 * 给父对话的规矩：实测里父对话收到「缺信息就回答它」，就对子对话说「诊断报告已确认」，
 * 还编了一句用户原话当授权，对用户说方案确认了（摸底报告第 1 条）。确认只认用户在报告上点的，面板的门禁也只认它
 */
export const DIAG_PARENT_RULE =
  '它在走 Bug 诊断流程：诊断报告只能由用户在报告上确认，你不能代为确认，你发给它的话也不算确认；给它或给用户的话里不要说方案已经确认，转述用户的话只能引用用户消息的原文（send_to_conversation 的 quote 写用户消息的 id，面板原样附上），没有原文就不要写「用户说过」。它在等确认时告诉用户去它的对话里看报告。'
