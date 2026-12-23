/**
 * 「上次评审之后又改了什么」（报告 B5，2026-12-23）：门禁按它决定要不要再评，不按计划换没换、改了几行决定。
 * - 没再改：上次评审照样算数，换了一份新计划也不用从头评；
 * - 又改了：接着上次评审的会话只看这部分（面板派评审时附增量，见 shared/engine/helpers.ts 的 reviewPart）；
 * - 只改了注释、文档、配置值：在 review_triage 里逐个文件写 skip 和原因，原因跟着收尾请求交给父对话。
 * 改了哪些文件由服务端按评审那一刻的样子比出来（server/exec/review-since.ts）：git 项目用快照，
 * P4、SVN、没有版本管理的用留底（ADR 0112）。接不上那一刻的（lost）要整份再看一次，写明原因，不能当成没改。
 */
import type { FileChange, TaskStep } from '../schema.ts'
import type { TriageItem } from './gate.ts'
import { verdictOf } from '../submitted.ts'
import { reviewSteps } from './reviewer.ts'

/** 评审之后又改了的一个文件。whole：看不到增量（命令行改的、二进制）的原因，复看时这个文件看整份 */
export type ChangedSince = FileChange & { whole?: string }

/** 最近一次评审之后的情况 */
export interface AfterReview {
  /** 拿哪一次评审比的：最近一次跑完、交了结论的 */
  base: TaskStep
  /** 那之后又改了的文件；空的就是没再改（lost 有值时说不清，不看它） */
  files: ChangedSince[]
  /** 接不上那次评审（留底清掉了、对话分叉出来的）的原因：说不清又改了什么，这次看整份 */
  lost?: string
  /** 这个对话的计划里（含已经收掉的）列过评审步骤：换了新计划不用再列一遍，从来没列过的照样要列 */
  planned: boolean
}

/** 复核方案、结论的评审不看代码：不能当成「代码评过了」 */
const NOT_CODE = '方案或结论'

/** 评审代码的子任务，按派的先后 */
export const codeReviews = (steps: TaskStep[], isReviewer: (agentId: string) => boolean): TaskStep[] =>
  reviewSteps(steps, isReviewer).filter((s) => s.params?.target !== NOT_CODE)

/** 跑完并交了结论的评审才算看过：失败、被停掉、没交结论的那次，它的快照不能拿来当「看过到这里」 */
export const reviewDone = (s: TaskStep) => s.status === 'done' && !!verdictOf(s)

/** 最近一次看过代码的评审 */
export const lastReviewed = (steps: TaskStep[], isReviewer: (agentId: string) => boolean): TaskStep | undefined =>
  codeReviews(steps, isReviewer).filter(reviewDone).at(-1)

/**
 * 免评说明点的是哪个文件：模型会写成 ./a.ts、反斜杠、绝对路径，或者只写文件名。
 * 只写文件名的要只对得上一个才算：写一条 index.ts 不能把每个目录里的 index.ts 都免掉
 */
function named(id: string, files: ChangedSince[]): string | undefined {
  const x = id.trim().replace(/\\/g, '/').replace(/^\.\//, '')
  if (!x) return undefined
  const paths = files.map((f) => f.path)
  if (paths.includes(x)) return x
  // 绝对路径：取对得上的最长一个（根目录的 a.md 和 docs/a.md 都是它的结尾）
  const abs = paths.filter((p) => x.endsWith(`/${p}`)).sort((a, b) => b.length - a.length)[0]
  const tail = paths.filter((p) => p.endsWith(`/${x}`))
  return abs ?? (tail.length === 1 ? tail[0] : undefined)
}

/** 又改了、也没写明免评原因的文件：这些要看增量 */
export function unreviewed(files: ChangedSince[], triage: TriageItem[]): ChangedSince[] {
  const skipped = new Set(triage.filter((x) => x.decision === 'skip').map((x) => named(x.id, files)))
  return files.filter((f) => !skipped.has(f.path))
}

/** 退回时、计划备注里列的文件：最多几个，后面写还有几个 */
export function fileNames(files: ChangedSince[], max = 8): string {
  const shown = files.slice(0, max).map((f) => `${f.path}（${f.whole ?? `+${f.add} -${f.del}`}）`)
  return `${shown.join('、')}${files.length > max ? ` 等 ${files.length} 个文件` : ''}`
}
