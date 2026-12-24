import type { Task, TaskMessage } from '../schema.ts'
import { settledSince, unacceptedFiles } from '../children/unaccepted.ts'
import { answeredAll, lastAsk } from '../run/answered.ts'
import { leftEdits } from './left-files.ts'
import { turnRecords, type TurnRecord } from './turn-records.ts'

type Kid = Partial<Pick<Task, 'parentTaskId' | 'resolved' | 'mergedAt' | 'child' | 'worktree'>> & {
  messages?: TurnRecord[]
}
type Asked = Kid & Partial<Pick<Task, 'turnDoneAt'>> & { messages?: Pick<TaskMessage, 'role' | 'at'>[] }

const latest = (at: string[]) => at.sort().at(-1) ?? ''

/**
 * 子对话改过文件、父对话从没收下（合回）过，现在又被用户全部撤掉了：返回撤光的时间，不是这种情况返回空串。
 * 整轮撤、在右栏一个个撤、撤回到前面（连文件一起）都算；撤回时留下了文件的不算。
 *
 * 这时分支和原分支一样、没有没收下的文件，看着和合回去、收下了没有两样，其实什么都没交出去：不记合回、不收口、
 * 不放行排在它后面的，父计划里等它的那一步接着等。凡是要按「合回了」「做完了」往下走的地方都先问这里，不各自推断。
 * 它又改了文件、父对话收下过、用户点了「解决」，就不再是这种情况；只是又说了几句话、什么都没改的还算。
 *
 * 只看每轮的记录会认错：记录里混着同一段时间用户改的文件，它自己改了又改回去的也还列着，把它剩下的那个撤掉以后
 * 看着还剩别的。所以用户撤完那一刻面板按实际内容对一次，什么都不剩就记下时间（child.undoneAt，记的地方见
 * server/tasks/merge/merged-back.ts），那之前的几轮不再逐个看。
 * 这一轮的记录一轮说完以后才写上：服务端按它往下走之前先等记完、数完（server/tasks/children/unaccepted.ts 的 countedTask）
 */
export function undoneSince(tk: Kid): string {
  if (!tk.parentTaskId || tk.resolved || settledSince(tk)) return ''
  const turns = turnRecords(tk).filter((m) => m.turnChanges!.files.length)
  if (!turns.length || turns.some((m) => m.turnChanges!.mergedAt)) return ''
  const seen = tk.child?.undoneAt ?? ''
  // 对过以后又改的：共用目录的看没收下几个文件，那里已经筛掉了别人改的；独立分支里只有它自己
  const again =
    seen && tk.worktree?.state !== 'active'
      ? unacceptedFiles(tk) > 0
      : turns.some((m) => m.at > seen && leftEdits(m.turnChanges).length)
  if (again) return ''
  const marks = turns.map(({ at, turnChanges: c }) => {
    // 2026-12-23 那版一个个撤的只记了文件、没记时间：按那一轮的时间算
    return latest([c!.revertedAt ?? '', c!.undoneAt ?? '']) || (c!.undone?.length ? at : '')
  })
  return latest([seen, ...marks])
}

/** 撤光以后它自己又请过父对话收尾：它知道改动没了还请收，照常收；撤之前请的不算 */
const askedAgain = (tk: Kid, undone: string) => (tk.child?.wrapRequest?.at ?? '') > undone

/** 同上，但撤光以后又请过收尾的不算：父对话收不收、父计划那一步怎么写看它 */
export function needsRedo(tk: Kid): string {
  const undone = undoneSince(tk)
  return undone && !askedAgain(tk, undone) ? undone : ''
}

/**
 * 撤光以后用户（父对话）又交代了它、还没答完：正在重做，或者重做到一半被停下、被面板重启打断。
 * 要不要重做已经有人定了：停下的按普通的「已中断」说，父对话继续时照常拉起来，不再问一遍
 */
export function redoing(tk: Asked): boolean {
  const undone = undoneSince(tk)
  const ask = lastAsk(tk.messages)
  if (!undone || !ask || ask.at <= undone) return false
  return !answeredAll({ turnDoneAt: tk.turnDoneAt, messages: tk.messages ?? [] }, { startedAt: '' })
}
