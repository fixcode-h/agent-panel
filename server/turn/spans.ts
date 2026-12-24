/**
 * 每轮改动的差异、状态、撤销只从这里读：git 项目的段是快照树（server/exec/git.ts），不是 git 的项目是面板的留底（./keep/，ADR 0112）。
 * 用的地方（改动卡片、本轮产出、工作总结、撤销和撤回）不用管是哪一种
 */
import { t } from '../../shared/i18n.ts'
import {
  MAX_DIFF,
  spansDiff as treeDiff,
  spansFileDiff as treeFileDiff,
  spansNameStatus as treeStatus,
  undoSpans as undoTree,
  type TreeSpan,
} from '../exec/git.ts'
import { isKept } from '../../shared/turn/unkept.ts'
import { keptDiff, keptStatus } from './keep/read.ts'
import { undoKept, type UndoResult } from './keep/undo.ts'

export type { UndoResult } from './keep/undo.ts'

/** 按来源切成一截一截（项目中途从 P4 换成 git 的对话两种都有），先后不变 */
function runsOf(spans: TreeSpan[]) {
  const out: { kept: boolean; spans: TreeSpan[] }[] = []
  for (const s of spans) {
    const k = isKept(s)
    if (out.at(-1)?.kept === k) out.at(-1)!.spans.push(s)
    else out.push({ kept: k, spans: [s] })
  }
  return out
}

/** 一个文件在几段改动里的差异，按先后拼起来 */
export async function spansFileDiff(cwd: string, spans: TreeSpan[], file: string): Promise<string> {
  const parts: string[] = []
  for (const r of runsOf(spans)) parts.push(await (r.kept ? keptDiff(r.spans, file) : treeFileDiff(cwd, r.spans, file)))
  const out = parts.filter(Boolean).join('\n')
  return out.length > MAX_DIFF ? `${out.slice(0, MAX_DIFF)}\n${t('…（差异太长，只显示前面一部分）')}` : out
}

/** 几段改动的完整差异（工作总结取代码用），不截断 */
export async function spansDiff(cwd: string, spans: TreeSpan[]): Promise<string> {
  const parts: string[] = []
  for (const r of runsOf(spans)) parts.push(await (r.kept ? keptDiff(r.spans) : treeDiff(cwd, r.spans)))
  return parts.filter(Boolean).join('\n')
}

/** 这几个文件最后是新建、修改还是删掉了 */
export async function spansNameStatus(cwd: string, spans: TreeSpan[], files: string[]) {
  const out = new Map<string, 'added' | 'modified' | 'deleted'>()
  for (const r of runsOf(spans))
    for (const [f, st] of await (r.kept ? keptStatus(r.spans, files) : treeStatus(cwd, r.spans, files)))
      out.set(f, st === 'modified' && out.get(f) === 'added' ? 'added' : st)
  return out
}

/**
 * 撤销几段改动：只撤这几段自己的，之后又改过的保留；有冲突一个都不动。
 * earlier 给出这个对话更早几轮改过某个文件的段（shared/conv-changes.ts 的 earlierSpans）：文件已经回到比它们还早的样子时不再撤。
 * mine 给出某个文件只该撤哪几段（同一处的 fileSpans）：单独撤掉过它的那几轮不能再撤一次，之后别的对话在同一处改的会被带走。
 * 留底那份这两样自己都查得到，用不着
 */
export async function undoSpans(
  cwd: string,
  spans: TreeSpan[],
  files: string[],
  earlier?: (file: string) => TreeSpan[],
  mine?: (file: string) => TreeSpan[],
): Promise<UndoResult> {
  const runs = runsOf(spans)
  if (runs.length > 1)
    throw new Error(t('这些改动一部分记在 git 里、一部分是面板的留底，不能一次撤；切到「这一轮」一轮一轮地撤'))
  return runs[0]?.kept
    ? undoKept(cwd, spans, files)
    : undoTree(cwd, spans, files, (f) => earlier?.(f).filter((s) => !isKept(s)) ?? [], mine)
}
