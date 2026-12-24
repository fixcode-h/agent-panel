import { unacceptedFiles } from '../../../shared/children/unaccepted.ts'
import { needsRedo } from '../../../shared/turn/undone.ts'
import type { Task } from '../../../shared/schema.ts'
import { placedFiles } from '../../attachments.ts'
import { gitRun, gitSnapshot } from '../../exec/git.ts'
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
 * nothingLeft 看不到的两种东西，在的话连目录、分支一起删就丢了：
 * - 目录现在不在它自己的分支上（用户让出分支去主目录里提交、分离 HEAD）：比的是目录里的，分支上另外的提交看不到；
 * - 子仓库里没提交的改动、新文件：主仓库只记它停在哪个提交上。
 * 问不出来也当有
 */
async function mayHideWork(tk: Task): Promise<boolean> {
  const { path: dir, branch } = tk.worktree!
  const on = await gitRun(dir, ['symbolic-ref', '-q', '--short', 'HEAD'])
  if (on.code !== 0 || on.stdout.trim() !== branch) return true
  const st = await gitRun(dir, ['--no-optional-locks', 'status', '--porcelain=v2', '--ignore-submodules=none'])
  // 第三列以 S 开头的是子仓库，后面三位是「停在的提交变了、里面改了没提交、里面有新文件」
  return st.code !== 0 || st.stdout.split('\n').some((l) => /^[12u] \S+ S(?!\.\.\.)/.test(l))
}

/**
 * 独立分支的改动撤光了、分支里真的什么都不剩：最多还有几个互相抵消的提交，合了没东西，删了也不丢东西。
 * 只看每轮的记录不够：撤光以后用户自己在分支里又改了、提交了的，记录里没有，得照常能合、不能跟着删
 */
export async function emptiedBranch(sc: TasksScope, tk: Task): Promise<boolean> {
  if (!isolated(tk) || !needsRedo((await countedTask(sc, tk.id)) ?? tk)) return false
  return (await nothingLeft(sc, tk.id)) && !(await mayHideWork(tk))
}
