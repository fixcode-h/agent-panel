/**
 * 和父对话共用目录的子对话：改了文件、还没被父对话收下（ADR 0035）。和独立分支的「还没合回」是一对，
 * 状态（convState 的 unfinished）、给父对话的上报、子对话栏、右栏「状态」、对话之间的等待都从这里读，不各拼一份。
 * 数目由服务端在一轮结束时算好（server/tasks/children/unaccepted.ts），存在 task.child.unaccepted 上
 */
import { t } from '../i18n.ts'
import type { Task } from '../schema.ts'
import { setChild } from './task-child.ts'

type Kid = Partial<
  Pick<Task, 'parentTaskId' | 'resolved' | 'worktree' | 'child' | 'mergedAt' | 'working' | 'turnDoneAt'>
>

/** 几个文件还没被收下。顶层对话、在独立分支里的（看合没合回）、已经标完成的（用户点了「解决」也算）都是 0 */
export const unacceptedFiles = (x: Kid): number =>
  x.parentTaskId && !x.resolved && x.worktree?.state !== 'active' ? (x.child?.unaccepted ?? 0) : 0

/** 上一次了结的时间：父对话收下，或者完成以后又被叫起来接着做，取晚的那个；都没有是空串。只有这之后改的才要再请验收 */
export const settledSince = (x: Pick<Kid, 'mergedAt' | 'child'>): string =>
  [x.mergedAt ?? '', x.child?.settledAt ?? ''].sort().at(-1)!

/**
 * 父对话收下（合回）的时间；收下以后又接着做、还没再收的不算：排在它后面的、等它合回的都不能凭上一次放行。
 * - 正在做的先不算：改没改要这一轮说完才知道；
 * - 共用目录的看又改了没有（unacceptedFiles）；
 * - 用户在页面上合的、自己用 git 合的分支还留着，合完又说过一轮就不算：没改的这一轮结束时面板会问 git 收口，还停着就是又改了
 * child.accepted 是父对话这次刚收下、面板还没收口（这一轮没说完、后台命令没跑完）：照算
 */
export function acceptedAt(x: Kid): string | undefined {
  if (!x.mergedAt || unacceptedFiles(x)) return undefined
  if (x.resolved || x.child?.accepted) return x.mergedAt
  const again = x.working || (x.worktree?.state === 'active' && (x.turnDoneAt ?? '') > x.mergedAt)
  return again ? undefined : x.mergedAt
}

/**
 * 完成的子对话又被叫起来接着做：重新算进行中，之前的改动从这一刻起都算了结。
 * 撤光以后收掉的（droppedAt）从没交过东西，没有了结这回事：记了的话它重做完又被撤光，会当成退回到收下时的样子、交付过了
 */
export function reopenChild(x: Pick<Task, 'resolved' | 'child' | 'worktree'>) {
  const dropped = !!x.child?.droppedAt
  x.resolved = false
  setChild(x, {
    ...(!dropped && { settledAt: new Date().toISOString() }),
    unaccepted: undefined,
    droppedAt: undefined,
  })
  // 分支是收掉时删的：改回还开着的，接着做之前会重建（edit-worktree.ts）。留着「丢弃」的话它直接改到父对话的目录里
  if (dropped && x.worktree?.state === 'discarded') x.worktree = { ...x.worktree, state: 'active' }
}

/** 为什么是「未完成」：对父对话说「你」，在它自己的页面上说「父对话」 */
export const unacceptedText = (x: Pick<Kid, 'mergedAt'>, to: 'parent' | 'user'): string => {
  if (to === 'parent') return x.mergedAt ? t('收下以后又改了文件，还没再请你验收') : t('改了文件，还没请你验收')
  return x.mergedAt ? t('收下以后又改了文件，还没再请父对话验收') : t('改了文件，还没请父对话验收')
}
