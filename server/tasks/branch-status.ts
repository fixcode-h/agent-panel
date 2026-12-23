import type { TaskWorktree } from '../../shared/schema.ts'
import { settleMerged } from '../../shared/tasks/settle.ts'
import { worktreeStatus, type WorktreeStatus } from '../exec/worktree-status.ts'
import type { TasksScope } from './scope.ts'
import { readTask } from './read.ts'

/**
 * 问 git 一个对话的独立分支合没合回去；返回 undefined 表示「刚被回收了」（改动都合回去了，分支和目录已经删掉）。
 *
 * 一轮结束的收口（completeChild）会自己把合回去的分支删掉，它可能正好和用户点「完成」、刷新分支列表撞在一起：
 * git 读到一半目录没了就报错，以前会当成「查不出来」拦住用户、列表上也写着读不出来。
 * 所以报错时先等正在做的那次收口做完再看一眼：记录上已经是「合回了」就照实说，其余的错误原样抛出去。
 */
export async function branchStatus(
  sc: Pick<TasksScope, 'live' | 'store' | 'completing'>,
  id: string,
  repo: string,
  wt: TaskWorktree,
): Promise<WorktreeStatus | undefined> {
  try {
    return await worktreeStatus(repo, wt)
  } catch (e) {
    await sc.completing.get(id)?.catch(() => {})
    if ((await readTask(sc, id))?.worktree?.state === 'merged') return undefined
    throw e
  }
}

/**
 * git 说分支已经合回去了：面板自己停下、只剩合回的对话改回答完了（见 settleMerged），和「已合并」的绿勾对得上。
 * 不经面板合的（父对话自己 git merge、用户在终端里合）没有别的地方知道，查分支状态时顺手核对。返回改没改
 */
export async function noteMerged(sc: Pick<TasksScope, 'live' | 'store'>, id: string): Promise<boolean> {
  const saved = await sc.store.edit(
    id,
    (tk) => {
      // 读的时候可能又开了一轮：「没在跑」要在写回之前看
      if (sc.live.has(id) || !settleMerged(tk)) return null
      return { status: tk.status, stopReason: tk.stopReason, messages: tk.messages }
    },
    // 只是有人打开了页面，不是它有了新动静：时间不动，不然在列表里跳到最前
    { keepUpdatedAt: true },
  )
  return !!saved
}
