import type { Task } from '../schema.ts'
import { settledSince } from '../children/unaccepted.ts'
import { leftEdits } from './left-files.ts'
import { turnRecords, type TurnRecord } from './turn-records.ts'

type Kid = Partial<Pick<Task, 'parentTaskId' | 'resolved' | 'mergedAt' | 'child'>> & { messages?: TurnRecord[] }

/**
 * 子对话改过文件、父对话从没收下（合回）过，现在又被用户全部撤掉了：返回撤光的时间，不是这种情况返回空串。
 * 整轮撤、在右栏一个个撤、撤回到前面（连文件一起）都算；撤回时留下了文件的不算。
 *
 * 这时分支和原分支一样、没有没收下的文件，看着和合回去、收下了没有两样，其实什么都没交出去：不记合回、不收口、
 * 不放行排在它后面的，父计划里等它的那一步接着等。凡是要按「合回了」「做完了」往下走的地方都先问这里，不各自推断。
 * 它又改了文件、父对话收下过、用户点了「解决」，就不再是这种情况；只是又说了几句话、什么都没改的还算
 */
export function undoneSince(tk: Kid): string {
  if (!tk.parentTaskId || tk.resolved || settledSince(tk)) return ''
  const turns = turnRecords(tk).flatMap((m) => (m.turnChanges!.files.length ? [m.turnChanges!] : []))
  if (!turns.length || turns.some((c) => c.mergedAt || leftEdits(c).length)) return ''
  return turns
    .map((c) => [c.revertedAt ?? '', c.undoneAt ?? ''].sort().at(-1)!)
    .sort()
    .at(-1)!
}

/** 撤光以后它自己又请过父对话收尾：它知道改动没了还请收，照常收；撤之前请的不算 */
const askedAgain = (tk: Kid, undone: string) => (tk.child?.wrapRequest?.at ?? '') > undone

/** 同上，但撤光以后又请过收尾的不算：父对话收不收、父计划那一步怎么写看它 */
export function needsRedo(tk: Kid): string {
  const undone = undoneSince(tk)
  return undone && !askedAgain(tk, undone) ? undone : ''
}
