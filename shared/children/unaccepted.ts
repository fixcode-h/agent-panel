/**
 * 和父对话共用目录的子对话：改了文件、还没被父对话收下（ADR 0035）。和独立分支的「还没合回」是一对，
 * 状态（convState 的 unfinished）、给父对话的上报、子对话栏、右栏「状态」、对话之间的等待都从这里读，不各拼一份。
 * 数目由服务端在一轮结束时算好（server/tasks/children/unaccepted.ts），存在 task.child.unaccepted 上
 */
import { t } from '../i18n.ts'
import type { Task } from '../schema.ts'
import { setChild } from './task-child.ts'

type Kid = Partial<Pick<Task, 'parentTaskId' | 'resolved' | 'worktree' | 'child' | 'mergedAt'>>

/** 几个文件还没被收下。顶层对话、在独立分支里的（看合没合回）、已经标完成的（用户点了「解决」也算）都是 0 */
export const unacceptedFiles = (x: Kid): number =>
  x.parentTaskId && !x.resolved && x.worktree?.state !== 'active' ? (x.child?.unaccepted ?? 0) : 0

/** 上一次了结的时间：父对话收下，或者完成以后又被叫起来接着做，取晚的那个；都没有是空串。只有这之后改的才要再请验收 */
export const settledSince = (x: Pick<Kid, 'mergedAt' | 'child'>): string =>
  [x.mergedAt ?? '', x.child?.settledAt ?? ''].sort().at(-1)!

/** 父对话收下（合回）的时间；收下以后又改了、还没再收的不算：排在它后面的、等它合回的都不能凭上一次放行 */
export const acceptedAt = (x: Kid): string | undefined => (unacceptedFiles(x) ? undefined : x.mergedAt)

/** 完成的子对话又被叫起来接着做：重新算进行中，之前的改动从这一刻起都算了结 */
export function reopenChild(x: Pick<Task, 'resolved' | 'child'>) {
  x.resolved = false
  setChild(x, { settledAt: new Date().toISOString(), unaccepted: undefined })
}

/** 为什么是「未完成」：对父对话说「你」，在它自己的页面上说「父对话」 */
export const unacceptedText = (x: Pick<Kid, 'mergedAt'>, to: 'parent' | 'user'): string => {
  if (to === 'parent') return x.mergedAt ? t('收下以后又改了文件，还没再请你验收') : t('改了文件，还没请你验收')
  return x.mergedAt ? t('收下以后又改了文件，还没再请父对话验收') : t('改了文件，还没请父对话验收')
}
