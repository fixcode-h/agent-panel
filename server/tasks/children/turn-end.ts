import { setChild } from '../../../shared/children/task-child.ts'
import type { Task } from '../../../shared/schema.ts'
import { haltedTurn } from '../../../shared/stop-reason.ts'
import type { TurnInfo } from '../../exec/turn-info.ts'
import { turnSettled } from '../../../shared/merge-stall.ts'
import { hasHeld } from '../../exec/delivery.ts'
import { worktreeStatus } from '../../exec/worktree-status.ts'
import { log } from '../../log.ts'
import { t } from '../../../shared/i18n.ts'
import { activePlan, openWork } from '../../../shared/plan/index.ts'
import { panelWrap } from '../../../shared/wrap-up.ts'
import { diagnosisLeft } from '../../../shared/bug/phase.ts'
import { isolated } from '../helpers.ts'
import type { TasksScope } from '../scope.ts'
import { turnAgain } from '../read.ts'
import type { ChildrenCtx } from './context.ts'
import { advanceChildTo } from './complete.ts'
import { reportChild } from './report.ts'
import { deliverOwedNudge, mergeOwedNudge } from '../../../shared/prompt/letters/wrap.ts'
import { childReviewOn } from './review-policy.ts'
import { childCountsOf } from './count.ts'
import { awaitingAt } from '../awaiting.ts'
import { letGo } from '../let-stop.ts'
import { unacceptedFiles } from '../../../shared/children/unaccepted.ts'
import { undoneSince } from '../../../shared/turn/undone.ts'
import { countedTask, noteUnaccepted } from './unaccepted.ts'
import { taskLog } from '../log.ts'

/**
 * 子对话一轮结束 / 整次执行结束时的收口：独立分支能收就收（advanceChildTo），没请收尾的提醒一次（nudgeMerge），
 * 计划没做完的推它接着做（drive.ts 的 nudgePlan），最后统一上报父对话（report.ts）
 */

/**
 * 一轮结束时要不要试着收口成完成：独立分支合没合回由 git 说了算，每轮都试；共用目录的看父对话收下没有
 * （收的时候它还在一轮里、后台命令没跑完，要等到这里才收得了，见 merge/after-merge.ts 的 childMerged）
 */
const closable = (tk: Task) => isolated(tk) || !!tk.child?.accepted

/**
 * 子对话这一轮结束了（CLI 报完成、停在等下一句，或者整次执行结束）：
 * 独立分支里的、父对话已经收下的先试着收口（条件都满足就完成、回收；只差请求收尾时提醒它一次），再统一上报父对话。
 * 放到下一拍：别在 CLI 收尾的回调里结束它
 */
export function settleChildTurn(ctx: ChildrenCtx, child: Task, turn?: TurnInfo) {
  const { sc } = ctx
  if (!child.parentTaskId) return
  if (closable(child) && !hasHeld(child.id) && !sc.merging.has(child.id) && !child.resolved) {
    setImmediate(
      () =>
        void settleChildWorktree(ctx, child.id, turn).catch((e) => {
          log.warn('task', '子对话一轮结束收口失败', { task: child.id, error: (e as Error).message })
          sc.alertOn(child.id, 'panel', t('这一轮结束后整理独立分支、上报父对话时出错'))(e)
        }),
    )
    return
  }
  void (async () => {
    // 共用目录的先数还有几个改过的文件没被父对话收下：提醒不提醒、状态是不是「未完成」都看它
    await noteUnaccepted(sc, child.id)
    const now = (await countedTask(sc, child.id)) ?? child
    // 共用目录的子对话（P4、没有版本管理）改完没请收尾：和独立分支一样提醒一次，评审、验收不因版本管理方式省掉
    if (!isolated(now) && !hasHeld(now.id) && !now.resolved && (await nudgeMerge(ctx, now))) return
    if (await ctx.drive.nudgePlan(now, turn)) return
    await reportChild(ctx, child.id)
  })().catch((e) => {
    log.warn('task', '子对话状态上报失败', { task: child.id, error: (e as Error).message })
    sc.alertOn(child.id, 'delivery', t('这个对话的状态没能报给父对话'))(e)
  })
}

/**
 * 一轮结束后收口子对话：条件都满足就标完成、回收独立分支（见 advanceChildTo，会上报「已完成」），
 * 只差「请父对话收尾」却没请的提醒它一次；其余照常上报现在的状态
 */
export async function settleChildWorktree(ctx: ChildrenCtx, childId: string, turn?: TurnInfo) {
  const { sc } = ctx
  await noteUnaccepted(sc, childId)
  // 独立分支的不用数，但这一轮改了什么一样要等记完：没等的话，撤光以后刚重做完的还当成撤光的，不催它合回、
  // 给父对话发「等它重做」，流程停在那里没有东西推（2026-12-24）
  const tk = await countedTask(sc, childId)
  if (!tk?.parentTaskId) return
  // 被叫停的（父对话停下、用户暂停……）只上报现在的状态（已中断），不在这时收口成完成、删独立分支：
  // 没开工的子对话按完成条件什么都不缺，会被误判成交付完了（摸底报告第 3 条）。继续时由它接着做
  const live = sc.live.get(childId)
  const halted = haltedTurn(live?.stop ? live.stopReason : tk.status === 'stopped' ? tk.stopReason : undefined)
  // 执行失败的也一样：刚开好分支、一行没改就失败时，分支和原分支一样，看着就像合回去了。父对话收下之后才失败的照常收
  const failed = tk.status === 'failed' && !tk.child?.accepted
  // 改动从没合回过、又被用户撤光的也一样：留着的进程被回收、又说了一轮没改东西，都会走到这里
  if (closable(tk) && !halted && !failed && !undoneSince(tk)) {
    // 诊断流程走到一半的不收：没列计划、临时日志也删干净了的话分支和原分支一样，按完成条件什么都不缺，
    // 用户刚同意根因就被标成完成、删掉目录，父对话以为修好了。用户点「解决」、父对话收下的不经这里或照常收
    const again = await editedAgain(sc, tk)
    if (!again && (tk.child?.accepted || !diagnosisLeft(tk))) {
      const { holds } = await advanceChildTo(ctx, childId)
      if (!holds.length) return
    }
    if (await nudgeMerge(ctx, tk)) return
  }
  if (await ctx.drive.nudgePlan(tk, turn)) return
  await reportChild(ctx, childId)
}

/**
 * 共用目录的子对话被父对话收下以后又动手改了文件、没再请收尾就停下：上次验收不再作数（清掉标记），照没请收尾的提醒它。
 * 不看这一眼的话会凭上次验收标完成，又改的没评过、父对话也不知道。独立分支的有没合回去的，git 那边就拦下了
 */
async function editedAgain(sc: TasksScope, tk: Task): Promise<boolean> {
  if (!tk.child?.accepted || !unacceptedFiles(tk)) return false
  await sc.store.edit(tk.id, (now) => {
    setChild(now, { accepted: undefined })
    return { child: now.child }
  })
  return true
}

/**
 * 子对话这一轮做完了，除了合回之外都做完了，却没请父对话收尾：推一条面板消息提醒它跑通验证后调用 submit_merge。
 * 只提醒一次，再结束还没请就照常上报父对话（未完成），由父对话决定。提醒发出去了返回 true
 */
async function nudgeMerge(ctx: ChildrenCtx, child: Task): Promise<boolean> {
  const { sc } = ctx
  if (!child.parentTaskId || sc.mergeNudged.has(child.id) || child.child?.wrapRequest) return false
  // 改动被用户撤光了：没有要收的，要不要重做由用户和父对话定
  if (undoneSince(child)) return false
  // 这一轮说完了就提醒（见 turnSettled）：保活的 CLI 一轮结束后 status 还是 running，只认 done 永远提醒不到
  if (!turnSettled(child) || turnAgain(sc, child)) return false
  // 用户停下、父对话收尾、归档删除这类被叫停的：不能再推它开新一轮，停止键按下去对话又自己跑起来（e2e 保活子对话那段撞到过）。
  // 页面切走、闲置回收只是收掉等下一句的进程，这一轮是正常做完的，照常提醒
  const live = sc.live.get(child.id)
  const why = live?.stop ? live.stopReason : child.stopReason
  if (why && why !== 'presence' && why !== 'idle') return false
  if (openWork(child).length) return false
  // 在等会推回来的结果（提问、后台命令、子任务、名下子对话……）：是在等，不是停在合回前。常驻服务不算，
  // 以前算进去，开着开发服务器的子对话做完了没有一处提醒它收尾（2026-12-23 复查）
  if (await awaitingAt(sc, child, 'merge', (id) => childCountsOf(ctx, id))) return false
  const text = isolated(child) ? await mergeText(sc, child) : await sharedText(sc, child)
  if (!text) return false
  // 用户放行它停在这里、或关掉了「没做完不收尾」：不提醒，照常上报父对话
  if (await letGo(sc, child, (data) => taskLog(child.id, '催合回', data))) return false
  sc.mergeNudged.add(child.id)
  const r = await sc.sendToChild(child.parentTaskId, child.id, text, 'build')
  // 没叫起来（整组对话到了用量上限）：不算提醒过，它下次接着做完时再提醒
  if (!r.ok) sc.mergeNudged.delete(child.id)
  return r.ok
}

/** 独立分支的子对话：分支里还有没合回去的东西，或者计划还停在「合回」这一步；没什么要合的返回空 */
async function mergeText(sc: TasksScope, child: Task): Promise<string> {
  const project = await sc.deps.projects.get(child.projectId)
  const st = project ? await worktreeStatus(project.path, child.worktree!).catch(() => null) : null
  if (!st) return ''
  // 分支已经在原分支里了（子对话或它派的子任务自己 git merge 过去），计划却还停在「合回」这一步：
  // 不提醒的话没人会去调用 submit_merge，计划一直卡在收尾、子对话也一直不算完成
  const wrapOpen = !!activePlan(child)?.steps.some((s) => panelWrap(s.wrapUp) && s.status !== 'done')
  if (st.merged && !wrapOpen) return ''
  const what = [st.ahead ? `${st.ahead} 个提交` : '', st.dirty ? `${st.dirty} 个未提交的文件` : ''].filter(Boolean)
  return mergeOwedNudge(st.merged ? { merged: true } : { merged: false, what })
}

/**
 * 共用目录的子对话（P4、没有版本管理、项目设成共用目录）改过文件却没请父对话验收：提醒它评审、验证后调用 submit_merge。
 * 计划里还挂着收尾（P4 分 changelist、请验收），或者没列计划但有改过的文件没被收下（unaccepted.ts 数的），都算没交付完；
 * 都没有返回空：收下以后只回答了几句话的不再催
 */
async function sharedText(sc: TasksScope, child: Task): Promise<string> {
  const plan = activePlan(child)
  const wrapOpen = !!plan?.steps.some((s) => panelWrap(s.wrapUp) && s.status !== 'done')
  // 列了计划的看收尾那一步还挂着没有（只读排查也要 submit_merge 交结果，评审只在改过文件时要求）；没列计划的看改没改文件
  const left = unacceptedFiles(child)
  if (plan ? !wrapOpen : !left) return ''
  return deliverOwedNudge(
    left || child.changes.length,
    !!plan?.steps.some((s) => s.wrapUp === 'p4' && s.status !== 'done'),
    await childReviewOn(sc, child),
  )
}

/** 子对话整次执行结束（成功、失败、被停）：和一轮结束走同一个收口（重复的上报会被去掉） */
export async function reportToParent(ctx: ChildrenCtx, task: Task) {
  if (!task.parentTaskId) return
  settleChildTurn(ctx, task)
}
