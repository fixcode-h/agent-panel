import { unacceptedFiles } from '../../../shared/children/unaccepted.ts'
import { needsRedo } from '../../../shared/turn/undone.ts'
import type { Task } from '../../../shared/schema.ts'
import { placedFiles } from '../../attachments.ts'
import { gitSnapshot } from '../../exec/git.ts'
import { unmergedFiles } from '../../exec/review-since.ts'
import { countedTask } from '../children/unaccepted.ts'
import { isolated } from '../helpers.ts'
import { readTask } from '../read.ts'
import type { TasksScope } from '../scope.ts'

/** 它改的还剩不剩：共用目录的刚重新数过没收下的，独立分支的看和原分支最近的共同提交还差不差内容（提交过又撤掉的也算没有了） */
export async function nothingLeft(sc: TasksScope, id: string): Promise<boolean> {
  const tk = await readTask(sc, id)
  if (!tk) return false
  if (!isolated(tk)) return !unacceptedFiles(tk)
  const dir = tk.worktree!.path
  const now = await gitSnapshot(dir, placedFiles(tk))
  // 比不出来（原分支没了、git 出错）就按每轮的记录认，不当成撤光了
  const left = now && (await unmergedFiles(dir, tk.worktree!, now).catch(() => undefined))
  return !!left && !left.size
}

/**
 * 独立分支的改动撤光了、分支里真的什么都不剩：最多还有几个互相抵消的提交，合了没东西，删了也不丢东西。
 * 只看每轮的记录不够：撤光以后用户自己在分支里又改了、提交了的，记录里没有，得照常能合、不能跟着删
 */
export async function emptiedBranch(sc: TasksScope, tk: Task): Promise<boolean> {
  return isolated(tk) && !!needsRedo((await countedTask(sc, tk.id)) ?? tk) && (await nothingLeft(sc, tk.id))
}
