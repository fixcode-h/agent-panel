import type { TaskStep } from './schema.ts'
import { clip } from './text.ts'

/**
 * 交回的结果怎么整理。工作流节点交给下游的输出超上限时存成文件只交开头；
 * 子任务交回派它的对话不限字数（用户 2026-12-25 定），只去掉前面边查边说的过程话。
 * 对话模式自动交回（engine 的 settleHelpers）和手动取（wait_results）走同一套
 */

/** 把交回的完整内容存成文件，返回路径；存不了返回空串（宿主不支持、写盘失败） */
export type SaveHandoff = ((step: Pick<TaskStep, 'id' | 'title'>, text: string) => Promise<string>) | undefined

/**
 * 交回的结果超出上限：完整内容存成文件，只交开头 + 文件路径。
 * 截断就必须写明全文在哪：存不了文件（宿主不支持、写盘失败）时整段交回，不能悄悄丢掉后半段
 * （评审的意见在后半段被截掉，派它的对话既看不到也找不到全文）
 */
export async function clipToFile(
  save: SaveHandoff,
  step: Pick<TaskStep, 'id' | 'title'>,
  text: string,
  limit: number,
  hint: string,
) {
  if (text.length <= limit) return text
  const file = save ? await save(step, text).catch(() => '') : ''
  if (!file) return text
  return `${clip(text, limit)}\n\n（完整结果有 ${text.length} 字，这里只附了开头。完整内容在文件 ${file}，${hint}）`
}

/**
 * 交回时去掉结论前面的过程话：子任务（尤其评审）边查边说「我先核对…」「再确认一点…」，这些整段跟着结论交回去，
 * 派它的对话要多读几千字（2026-12-11 实跑导出：两次评审 6.7k + 4.1k 字，一半是过程话）。
 * 有二级标题（总结、评审结论的「## …」）时从第一个二级标题开始交，前面没有标题的那些段落算过程话；
 * 没有二级标题的照旧整段交，过程原文用户在子任务里点开还能看到
 */
export function conclusionOnly(text: string): string {
  const m = /^## \S/m.exec(text)
  if (!m || m.index === 0) return text
  const before = text.slice(0, m.index)
  if (/^#{1,6} /m.test(before)) return text
  return text.slice(m.index)
}

/** 一条回复写到这么长，就不是「我先看看……」这种过程话了 */
const REPORT_CHARS = 500

/**
 * 一轮里的几条回复，哪些是真正的结果：从第一条有标题、或者写到 REPORT_CHARS 以上的开始算，前面几十上百字一条的过程话不要。
 * 子任务查了 66 步、每步说一句，过程话先占满当时的 4000 字上限，最后那份近一万字、结论写在开头的报告一个字都没交回去
 * （用户 2026-12-25 的真实对话）；上限去掉以后，它们还是会把结论压到几千字后面。一条像样的都没有时照旧全交
 */
export function finalReport(texts: string[]): string {
  const real = (x: string) => x.length >= REPORT_CHARS || /^#{1,6} \S/m.test(x.replace(/^```[\s\S]*?^```/gm, ''))
  return texts.slice(Math.max(0, texts.findIndex(real))).join('\n\n')
}

interface Reply {
  text?: string
  report?: string
}
/** 没交结果补问了一轮：两轮的回复接起来。补问那一轮多半只说一句「已交」，报告在前一轮里，两轮的都要带上 */
export function joinReplies(a: Reply, b: Reply): { text: string; report?: string } {
  const both = (x = '', y = '') => [x, y].filter(Boolean).join('\n\n')
  const text = both(a.text, b.text)
  return a.report || b.report ? { text, report: both(a.report ?? a.text, b.report ?? b.text) } : { text }
}

/**
 * 一批子任务交回的输出：id → 去掉过程话的全文，没有输出的不在里面。
 * 不设上限、也不按个数分份额（用户 2026-12-25：「子任务交回不要限制字数」）：原来每个 4000 字、一批合计 12000 字，
 * 超出的只带开头 + 全文文件的位置，派它的对话不是漏看后半段，就是再花一轮去读文件
 */
export function batchOutputs(kids: TaskStep[]) {
  return new Map(kids.filter((k) => k.status === 'done' && k.output).map((k) => [k.id, conclusionOnly(k.output)]))
}
