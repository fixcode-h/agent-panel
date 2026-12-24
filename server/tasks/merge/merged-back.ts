import { setChild } from '../../../shared/children/task-child.ts'
import type { Project, Task } from '../../../shared/schema.ts'
import { childFacts, convState } from '../../../shared/task.ts'
import { markWrapUp } from '../../../shared/plan/index.ts'
import { settleMerged } from '../../../shared/tasks/settle.ts'
import { t } from '../../../shared/i18n.ts'
import { unacceptedFiles } from '../../../shared/children/unaccepted.ts'
import { undoneSince } from '../../../shared/turn/undone.ts'
import { placedFiles } from '../../attachments.ts'
import { hasHeld } from '../../exec/delivery.ts'
import { gitSnapshot } from '../../exec/git.ts'
import { unmergedFiles } from '../../exec/review-since.ts'
import type { WorktreeStatus } from '../../exec/worktree-status.ts'
import { log } from '../../log.ts'
import { isolated } from '../helpers.ts'
import { idleTask, readTask, turnAgain } from '../read.ts'
import type { TasksScope } from '../scope.ts'
import { alignParentPlan } from './report.ts'
import { forgetLostMerge, markMergedTurns } from './merged-turns.ts'
import { branchStatus } from '../branch-status.ts'
import { recountUnaccepted } from '../children/unaccepted.ts'
import { dropWrapRequest } from '../children/wrap-request.ts'

/**
 * 独立分支不经 finish_child 合回去以后面板要跟上的事：用户在页面上点「合并」（worktree-routes.ts），
 * 或者父对话、用户自己 git merge、面板查分支状态时才认出来的，两处都走 afterBranchMerged。
 *
 * 做完、停着的子对话不会再有一轮结束去收口，不在这里放行的话，排在它后面的子对话（create_conversation 的 after）
 * 和等它「合回」的对话要一直等到父对话停下再继续（routes/conversation/merged-kids.ts）才开始。
 * 只放行，不收口、不删分支：合完用户可能接着在里面改，收口照旧留给父对话继续的时候。
 */

/**
 * 除了合回，别的都做完了：没有又开工、排着下一句，计划、诊断、后台命令、子任务、提问、确认也都收了。
 * 还差别的先不记合回时间：它自己接着做完时，一轮结束的收口（children/turn-end.ts）会记完成、放行
 */
const allDone = (sc: TasksScope, tk: Task) =>
  !turnAgain(sc, tk) &&
  !sc.startQueue.has(tk.id) &&
  !hasHeld(tk.id) &&
  convState(childFacts(idleTask(sc, tk), { background: sc.pendingJobs(tk.id) })) === 'done'

/**
 * 把「已经合回去了」记到对话上，返回改没改、是不是可以放行等它的（做完的子对话）：
 * - 面板自己停下、只剩合回的改回答完了（settleMerged），和「已合并」的绿勾对得上；
 * - 计划里只剩「合回」那一步的标完成：自己用 git 合的没有别的地方替它标；
 * - 做完的子对话记合回时间（Task.mergedAt）：等它的对话按这个时间判断（shared/children/after.ts、shared/conv-watch）。
 * by 是 page（刚在页面上合的）时每次都记新的时间；是 git（查分支状态时认出来）时，做完最近一轮以后记过的不再记，
 * 不然每次打开页面都算又合了一次。改动从没合回过、又撤光了的，分支和原分支一样不是因为合回去了：git 认出来的什么都不记
 */
async function noteMerged(sc: TasksScope, id: string, by: 'page' | 'git') {
  let ready = false
  const saved = await sc.store.edit(
    id,
    (tk) => {
      // 问 git、合并都等过一阵：又开了一轮、收口删掉了分支的，不拿刚才的结果改它。
      // 「没在跑」要在写回之前看，所以都在这里判
      if (!isolated(tk) || (by === 'git' && undoneSince(tk))) return null
      // 先在副本上标「合回」那一步：别的没做完时不能动，还没提交过改动的分支 git 也说「合回了」
      const next: Task = { ...tk, plans: structuredClone(tk.plans) }
      const wrapped = markWrapUp(next, 'merge', 'done', `已合回「${tk.worktree!.baseBranch}」`)
      const settled = !sc.live.has(id) && settleMerged(next)
      ready = !!tk.parentTaskId && !tk.resolved && allDone(sc, next)
      const mark = ready && (by === 'page' || !tk.mergedAt || tk.mergedAt < (tk.turnDoneAt ?? ''))
      if (!settled && !mark) return null
      return {
        status: next.status,
        stopReason: next.stopReason,
        messages: next.messages,
        ...(wrapped && { plans: next.plans }),
        ...(mark && { mergedAt: new Date().toISOString() }),
      }
    },
    // 只是有人打开了页面、点了合并，不是它有了新动静：时间不动，不然在列表里跳到最前
    { keepUpdatedAt: true },
  )
  const entry = sc.live.get(id)
  if (saved && entry) entry.rev++
  return { changed: !!saved, ready }
}

/** 分支合回去了：记到对话上（合回去的几轮在它这里不能再撤），父计划里等它的那一步对齐，排在它后面的子对话马上开始 */
export async function afterBranchMerged(sc: TasksScope, id: string, by: 'page' | 'git') {
  await markMergedTurns(sc, id)
  const { changed, ready } = await noteMerged(sc, id, by)
  // 查出来的没有新变化：上次认出来时都做过了，不在每次打开页面时重来
  if (by === 'git' && !changed) return
  const child = await readTask(sc, id)
  if (!child?.parentTaskId) return
  await alignParentPlan(sc, child)
  if (ready) release(sc, child.parentTaskId, id)
}

/** 放行父对话名下排在后面的子对话。不等启动完：页面在等结果。启动过的不会再启动一次（after-deps.ts 的 launch 启动前再核对） */
const release = (sc: TasksScope, parentId: string, id: string) =>
  void sc.releaseAfter(parentId).catch((e) => {
    log.error('task', '启动排在后面的子对话失败', { task: id, error: (e as Error).message })
    sc.alertOn(parentId, 'panel', t('启动排在后面的子对话时出错'), 'error')(e)
  })

/** 刚问过 git 一个对话的分支合没合回去：不经面板合的在这里记上，合回以后又被用户在原分支上退掉的把记号去掉 */
export async function noteBranchStatus(sc: TasksScope, tk: Task, project: Project, st: WorktreeStatus) {
  if (st.merged) await afterBranchMerged(sc, tk.id, 'git')
  else await forgetLostMerge(sc, tk, () => sc.worktreeHome(tk, project))
}

/**
 * 子对话要撤文件之前先问一次 git：父对话、用户自己 git merge 的，没人打开过分支列表时面板还不知道，
 * 照常撤就只撤到分支里那一份。认出来的和查分支状态时一样处理。要等 git，调用方之后重新取对话、再看一次在不在执行。
 * git 查不出来就按面板记下的来：撤销自己也要用 git，真坏了会报出来
 */
export async function askMerged(sc: TasksScope, tk: Task) {
  if (!tk.parentTaskId || !isolated(tk)) return
  const project = await sc.deps.projects.get(tk.projectId)
  const st = project && (await branchStatus(sc, tk.id, project.path, tk.worktree!).catch(() => null))
  if (project && st) await noteBranchStatus(sc, tk, project, st)
}

/**
 * 用户在页面上撤销了改动之后对一次：收下（合回）以后又改的撤光了，就回到收下时的样子。
 * 子对话已经停着，不会再有一轮结束去对，不在这里对的话页面、父计划一直写它没做完，排在后面的一直不开始。
 * 从没收下过、撤光了的不放行：父计划里写明在等它重做（noteUndone）
 */
export async function afterUndo(sc: TasksScope, id: string) {
  const tk = await readTask(sc, id)
  if (!tk?.parentTaskId) return
  const own = isolated(tk)
  const had = own || (await recountUnaccepted(sc, id))
  if (await noteUndone(sc, id, had)) return alignParentPlan(sc, tk)
  if (own) return askMerged(sc, tk)
  const now = had && (await readTask(sc, id))
  if (!now || !now.parentTaskId || unacceptedFiles(now)) return
  await alignParentPlan(sc, now)
  release(sc, now.parentTaskId, id)
}

/**
 * 撤回到前面、重新生成（对话已经截好）之后对一次，files 是连文件一起撤了。和撤销不一样，收下以后又改的撤光了也不在这里放行：
 * 用户马上要接着说，放行了后面的就拿不到它接下来改的
 */
export async function afterRewind(sc: TasksScope, id: string, files: boolean) {
  const tk = await readTask(sc, id)
  if (!tk?.parentTaskId) return
  const had = isolated(tk) || (await recountUnaccepted(sc, id))
  if (await noteUndone(sc, id, files && had)) await alignParentPlan(sc, tk)
}

/**
 * 从没收下过、改动又撤光了的，记到对话上（child.undoneAt，之后按 shared/turn/undone.ts 的 undoneSince 认）；不是这种情况返回 false。
 * check 是刚撤过文件、要按实际内容看还剩不剩：每轮的记录里混着用户自己改的、它改了又改回去的，光看记录会以为还没撤完。
 * 撤光以前请的收尾作废，催过合回的也不算：说的都是已经没有了的改动
 */
async function noteUndone(sc: TasksScope, id: string, check: boolean): Promise<boolean> {
  const gone = check && (await nothingLeft(sc, id))
  const at = new Date().toISOString()
  const saved = await sc.store.edit(
    id,
    (tk) => {
      // 收下过、一轮都没改过、点了「解决」的，undoneSince 自己会排除
      if (!undoneSince(gone ? { ...tk, child: { ...tk.child, undoneAt: at } } : tk)) return null
      setChild(tk, { undoneAt: at })
      dropWrapRequest(sc, tk, 'undone')
      return { child: tk.child, plans: tk.plans }
    },
    { keepUpdatedAt: true },
  )
  if (!saved) return false
  sc.mergeNudged.delete(id)
  const entry = sc.live.get(id)
  if (entry) entry.rev++
  return true
}

/** 它改的还剩不剩：共用目录的刚重新数过没收下的，独立分支的看和原分支最近的共同提交还差不差内容（提交过又撤掉的也算没有了） */
async function nothingLeft(sc: TasksScope, id: string): Promise<boolean> {
  const tk = await readTask(sc, id)
  if (!tk) return false
  if (!isolated(tk)) return !unacceptedFiles(tk)
  const dir = tk.worktree!.path
  const now = await gitSnapshot(dir, placedFiles(tk))
  // 比不出来（原分支没了、git 出错）就按每轮的记录认，不当成撤光了
  const left = now && (await unmergedFiles(dir, tk.worktree!, now).catch(() => undefined))
  return !!left && !left.size
}
