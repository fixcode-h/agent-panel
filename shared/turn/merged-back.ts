import type { Task, TaskMessage } from '../schema.ts'
import { convChanges, type ConvChanges } from '../conv-changes.ts'
import { t } from '../i18n.ts'
import { turnRecords } from './turn-records.ts'

/**
 * 子对话在独立分支里改的、已经合回父对话的几轮改动（TurnChanges.mergedAt，记的地方见 server/tasks/merge/merged-turns.ts）。
 *
 * 合回以后分支和目录还留着，用户可能接着在里面改。这时在子对话里撤这几轮，只撤得到分支里那一份，父对话目录里的还在，
 * 看着撤了其实没撤。所以这几轮在子对话里不能撤，要让父对话去撤（父对话的改动卡片里没有子对话合进来的这几轮）；合回之后又改出来的照样能撤。
 * 页面上按钮怎么画、三个撤销接口和撤回放不放行都调这里，两边算的是同一批轮次
 */

type Kid = Partial<Pick<Task, 'parentTaskId' | 'worktree'>>
type Records = Partial<Pick<Task, 'mergedAt'>> & Parameters<typeof turnRecords>[0]
type Turn = Pick<TaskMessage, 'id' | 'turnChanges'>

/**
 * 这一轮的改动在父对话里，分支里撤了也没用。撤销过的照旧算撤销过；
 * 分支收掉以后（不是 active）子对话的目录就是父对话的目录，在这里撤的就是父对话里那份，照常能撤
 */
export const mergedBack = (tk: Kid, m: Pick<TaskMessage, 'turnChanges'>) =>
  !!tk.parentTaskId && tk.worktree?.state === 'active' && !!m.turnChanges?.mergedAt && !m.turnChanges.revertedAt

/**
 * 这几条消息里的改动分成两份：undo 是还撤得了的，merged 是已经合回父对话、这里撤不了的那几轮改过的文件。
 * left 是去掉了合回那几轮改动的消息：按文件取要撤的段（fileSpans）时从它取，从原来的消息取会连合回去的一起撤
 */
export function undoable(tk: Kid, messages: Turn[]): { undo: ConvChanges; merged: string[]; left: Turn[] } {
  const merged = new Set<string>()
  const left = messages.map((m) => {
    if (!mergedBack(tk, m)) return m
    // 合回之前就单独撤掉的没有合进父对话
    for (const f of m.turnChanges!.files) if (!m.turnChanges!.undone?.includes(f.path)) merged.add(f.path)
    return { id: m.id }
  })
  return { undo: convChanges(left), merged: [...merged], left }
}

/**
 * 这个子对话合回过父对话、分支还留着：单独撤一个文件只退到上次合回时的样子（server/tasks/merge/merged-turns.ts 的 undoRef）。
 * 带记号的那几轮可能已经被撤回截掉，以前的版本合回的又没有记号，所以两处都看
 */
export const mergedOnce = (tk: Kid & Records): boolean =>
  !!tk.parentTaskId &&
  tk.worktree?.state === 'active' &&
  (!!tk.mergedAt || turnRecords(tk).some((m) => mergedBack(tk, m)))

/** 一个文件撤不撤得了：all 都合回去了、这里撤不了，part 合回以后又改过、只撤得到上次合回的样子，空是没合回过 */
export function fileMerged(tk: Kid & Records, path: string): 'all' | 'part' | '' {
  const turns = turnRecords(tk)
  const { undo, merged } = undoable(tk, turns)
  if (merged.includes(path)) return undo.files.some((f) => f.path === path) ? 'part' : 'all'
  // 一轮都没有记号的认不出这个文件合没合过，但撤到哪是一样的：写合回时的样子
  return !merged.length && mergedOnce(tk) ? 'part' : ''
}

/** 按钮、菜单上写的和接口拒绝时回的是同一句话 */
export const mergedBackText = () => t('已经合回父对话，要撤就让父对话去撤')
