import { setChild } from '../../../shared/children/task-child.ts'
import {
  advanceChild,
  childFlowOf,
  childHolds,
  childHoldText,
  runRunning,
  type ChildFlowStop,
  type ChildHold,
} from '../../../shared/task.ts'
import type { Task } from '../../../shared/schema.ts'
import { reclaimWorktree, releaseWorktree } from '../../exec/worktree.ts'
import { looseText, statusUnknownText } from '../../exec/worktree-status.ts'
import { integrateBranch, type IntegrateResult } from '../../exec/worktree-integrate.ts'
import { log } from '../../log.ts'
import { t } from '../../../shared/i18n.ts'
import { settlePlan } from '../../../shared/plan/index.ts'
import { settleMerged } from '../../../shared/tasks/settle.ts'
import { killTree } from '../../exec/process.ts'
import { killTaskClis } from '../../exec/orphans.ts'
import { isolated } from '../helpers.ts'
import { branchStatus } from '../branch-status.ts'
import { markMergedTurns } from '../merge/merged-turns.ts'
import { needsRedo } from '../../../shared/turn/undone.ts'
import { emptiedBranch } from '../merge/nothing-left.ts'
import { countedTask } from './unaccepted.ts'
import { readTask, turnAgain } from '../read.ts'
import type { TasksScope } from '../scope.ts'
import type { Live } from '../types.ts'
import type { ChildrenCtx } from './context.ts'
import { reportChild, reportKey } from './report.ts'
import { stopChildHelpers } from './stop.ts'

/**
 * 子对话的彻底完成（ADR 0003）：完成流转的唯一入口 advanceChildTo、第 4 步置完成（completeChild）、
 * 用户点「解决」时的收口（settleChildForUser），以及合回分支的 git 部分（integrate）
 */

/**
 * 正在做的「彻底完成」只做一次：并发的两次收尾共用同一次，不重复删（见 ChildrenCtx.completing）
 */
function completeChildOnce(
  ctx: ChildrenCtx,
  childId: string,
  opened?: Live,
  emptied = false,
): Promise<void | ChildFlowStop> {
  const { completing } = ctx
  const running = completing.get(childId)
  if (running) return running
  const p = completeChild(ctx.sc, childId, opened, emptied).finally(() => {
    if (completing.get(childId) === p) completing.delete(childId)
  })
  completing.set(childId, p)
  return p
}

/**
 * 第 4 步：子对话这一侧把自己置为完成。
 * 独立分支的目录和分支只在这一步回收（合并成功不等于做完了，别在别处删目录：
 * 还在跑、计划没做完、后台命令还在写目录时删了就把改动一起丢了），
 * 交回原因就停在原地，父对话那边也看不到「已完成」。
 * opened：这次收尾开始时的那份执行（没在执行就是空）。
 * emptied：改动撤光了、用户点了「解决」不重做的，分支上还有互相抵消的提交，连提交一起删
 */
async function completeChild(
  sc: TasksScope,
  childId: string,
  opened?: Live,
  emptied = false,
): Promise<void | ChildFlowStop> {
  const entry = sc.live.get(childId)
  // 这次收尾推进到一半时用户又发消息继续了：执行位上已经是新的一轮，这次完成作废，不然刚重建的分支又被标成「已合并」。
  // 比的是执行位，不是任务对象：同一个对话在内存里只有一份，新旧两轮拿着的任务是同一个
  if (entry && entry !== opened) return { holds: ['working'], info: t('子对话又开始执行了，等这一轮结束再收尾') }
  const tk = await readTask(sc, childId)
  if (!tk) return
  // 改动从没收下过、撤光了，用户点了「解决」不重做：完成以后就认不出来了，在这里记下，父对话才不会当成做好了
  const dropped = !!needsRedo((await countedTask(sc, childId)) ?? tk)
  // 彻底完成就不再留着会话进程：共用父目录的子对话也一样。
  // 以前这一步只在独立分支里做，共用目录的子对话 resolved 之后 CLI 还在等下一句，
  // 只能等 presence 宽限期（未读的连计时都不排）兜底，实测会留下十几个没人用的进程。
  // 原因写 finish：界面和引擎都按「做完后收尾」处理，不显示成「这一轮被中断」
  // 限时：CLI 取消等待后不退出时强制停掉，收尾不能一直卡着（父对话再交代任务会跟着卡住）
  // 共用目录的子对话按设置「子对话完成后保留」再留几分钟：这段时间里父对话接着交代，直接交给同一个进程。
  // 独立分支的不留：下面马上要删它的目录，CLI 的工作目录没了，再交给它也跑不了
  const kept = entry && !isolated(tk) ? await sc.keepDoneChild(childId, entry) : false
  if (entry && !kept) await sc.endLive(childId, entry, 'finish')
  // 后台命令结果推回来还要开新一轮，彻底完成时一起停掉
  await sc.background.stop(childId)
  const wt = isolated(tk) ? tk.worktree! : undefined
  if (wt) {
    const project = await sc.deps.projects.get(tk.projectId)
    const info = project
      ? await dropBranch(sc, tk, project.path, emptied).catch((err) => {
          log.warn('task', '彻底完成后删除独立分支失败', { task: childId, error: (err as Error).message })
          sc.alertOn(childId, 'worktree', t('对话完成了，但删除独立分支失败，分支和目录还留着'))(err)
          return ''
        })
      : ''
    // 目录或分支删不掉：仍算没合回去，下次再收一次
    if (info) return { holds: ['unmerged'], info }
  }
  // 等进程退出、等 git 删目录的时候别处可能改过它，卡住的那一轮还可能被放弃、换了一份（store.detach）：
  // 取现在的，只改完成要改的这几样
  const now = (await readTask(sc, childId)) ?? tk
  if (wt) {
    // 撤光不做了的记成丢弃：什么都没合回去，记成合回的话分支列表、状态都会说「已合并」。
    // 又交代它做时改回来、重建分支（reopenChild）
    now.worktree = { ...wt, state: dropped ? 'discarded' : 'merged', note: dropped ? '' : wt.baseBranch }
    if (!dropped) settleMerged(now)
  }
  now.resolved = true
  setChild(now, {
    wrapRequest: undefined,
    accepted: undefined,
    droppedAt: dropped ? new Date().toISOString() : undefined,
  })
  now.updatedAt = new Date().toISOString()
  if (entry) entry.rev++
  await sc.store.update(childId, now)
  // 改动交出去了：共用目录里它名下的认领到这里才放（finish_child、用户点解决、一轮结束收口都经这一步）
  sc.claims.release(tk.parentTaskId!, childId)
  // 落到 resolved 之后再核对一次：上面只停得到本进程 live 里的那一轮，
  // 重启前留下的、或某条路径漏停的 CLI 还挂在登记里（任务已经完成了，进程留着没人要）。
  // 日志由 killTaskClis 写，里面带任务和 pid。保留期里的那个是特意留着的，到点由保留期结束
  if (!kept)
    await killTaskClis(childId, killTree).catch((err) =>
      log.warn('task', '收尾后回收子对话的 CLI 进程失败', { task: childId, error: (err as Error).message }),
    )
}

/** 彻底完成时删独立分支，返回没删掉的原因。撤光了的删之前再看一眼：停进程、停后台命令的这会儿里面可能又多了东西 */
async function dropBranch(sc: TasksScope, tk: Task, repo: string, emptied: boolean): Promise<string> {
  if (!emptied) return releaseWorktree(repo, tk.worktree!, [])
  return (await emptiedBranch(sc, tk)) ? reclaimWorktree(repo, tk.worktree!) : childHoldText(['unmerged'])
}

/**
 * 用户手动点「解决」（PATCH resolved: true）时先把这一侧能停的停掉、把计划收口（见 plan.ts 的 settlePlan）：
 * 用户的预期是「我点解决了，剩下的步骤就算做完」，不该被「计划没做完」挡住。
 * 父对话收尾（finish_child）、一轮结束收口、后台命令结束都不走这里，仍要求计划真做完。
 * 停不掉或不该跟着收口的（这一轮还在跑、工作流运行、待回答的提问与请求）原样交回，不硬标完成。
 */
async function settleChildForUser(
  sc: TasksScope,
  childId: string,
  tk: Task,
  opened?: Live,
): Promise<{ holds: ChildHold[]; info: string } | undefined> {
  // 这一轮还在执行：先按原样拒，写进去就成了「已解决但还在跑」
  if (tk.working) return { holds: ['working'], info: childHoldText(['working']) }
  // 停不掉的（工作流运行、待回答的提问 / 请求）先判：不能先把在跑的子任务杀了再告诉他解决不了
  const left = childHolds({
    workflow: runRunning(tk),
    asking: tk.child?.parentAsks?.length ?? 0,
    requests: tk.requests.length,
  })
  if (left.length) return { holds: left, info: childHoldText(left) }
  // 派出去的子任务还在跑：用现有的 stopHelper 停掉，等它真的停下后再收口
  const stopped = await stopChildHelpers(sc, childId, tk)
  if (!stopped.ok) return { holds: ['helpers'], info: stopped.info }
  // 后台命令同理：还在跑就没法收口，也不该留个孤儿进程
  await sc.background.stop(childId)
  // 停子任务 / 停后台命令都要等一会儿，期间用户可能又发消息继续：执行位上是新的一轮就不收了，
  // 不然新一轮刚开始计划就被划成全部做完（completeChild 有同样的检查）
  const now = (await readTask(sc, childId)) ?? tk
  const cur = sc.live.get(childId)
  if (cur && cur !== opened) return { holds: ['working'], info: t('子对话又开始执行了，等这一轮结束再收尾') }
  const settled = settlePlan(now)
  if (settled) {
    log.info('task', '用户点「解决」：计划收口成全部完成', { task: childId, settled })
    now.updatedAt = new Date().toISOString()
    if (cur) cur.rev++
    await sc.store.update(childId, now)
  }
  return undefined
}

/**
 * 子对话完成状态的唯一入口：按 wrapup → plan → pending → complete → report → list 走一遍（见 advanceChild）。
 * 用户点「解决」、父对话收尾、一轮结束收口、后台命令结束都走这里：父对话侧的动作只是发起这一趟流转，
 * 判定和置完成仍然在子对话这一侧，父对话不直接改子对话的最终状态。
 * 还差什么就原样交回去（原因给用户看），不跳步、不重复置完成、不重复上报。
 * quiet：父对话自己发起的收尾（finish_child），结果已经在工具结果里，不再往父对话里推一条「已完成」
 * fromUser：用户手动点「解决」发起的，先把计划收口（见 settleChildForUser）；别的入口都不传
 */
export async function advanceChildTo(
  ctx: ChildrenCtx,
  childId: string,
  opts: { quiet?: boolean; fromUser?: boolean } = {},
): Promise<{ holds: ChildHold[]; info: string }> {
  if (!opts.fromUser) return advance(ctx, childId, opts)
  // 用户点了两次（两个窗口、手机加电脑）、或者面板正好在收它：等前一次收完再看，不然正删到一半的分支会被说成没合回。
  // 只有用户点的等：一轮结束的收口可能就在前一次收尾里面，等它会互相等住
  return ctx.sc.mergeLock(`resolve:${childId}`, async () => {
    await ctx.completing.get(childId)?.catch(() => {})
    return advance(ctx, childId, opts)
  })
}

async function advance(
  ctx: ChildrenCtx,
  childId: string,
  opts: { quiet?: boolean; fromUser?: boolean },
): Promise<{ holds: ChildHold[]; info: string }> {
  const { sc, reportedDone, reportedState } = ctx
  const opened = sc.live.get(childId)
  let tk = await readTask(sc, childId)
  if (!tk?.parentTaskId) return { holds: [], info: '' }
  // 新的一轮正在启动：working 还没标上，照常判会把它当成交付完了、删掉它马上要用的目录
  if (turnAgain(sc, tk)) return { holds: ['working'], info: childHoldText(['working']) }
  let emptied = false
  if (isolated(tk)) {
    const project = await sc.deps.projects.get(tk.projectId)
    // 合没合回去要问 git：分支被删、目录被手动清理过时任务上记的 state 不可信
    let error = project ? '' : t('任务所属的项目已经不存在')
    const st = project
      ? await branchStatus(sc, childId, project.path, tk.worktree!).catch((e: Error) => {
          error = e.message
          log.warn('task', '查不出子对话的独立分支合没合回', { task: childId, error })
          return null
        })
      : null
    // git 没读出来就是不知道：不标完成也不删，但也不把已经完成的改回未完成（一次超时不该让父对话再收一遍）
    if (st === null) return { holds: ['unmerged'], info: statusUnknownText(error) }
    // 父对话自己 git merge 的，一轮结束走到这里才认出来：计划没做完时分支还要留着接着改，合回去的几轮先记上
    if (st?.merged) await markMergedTurns(sc, childId)
    // 问 git 要等：取现在的再改
    tk = (await readTask(sc, childId)) ?? tk
    // 改动撤光了、用户点「解决」不重做：分支上只剩互相抵消的提交，没有要合的，不能反过来叫他先去合并
    emptied = !!opts.fromUser && !!st && !st.merged && !st.loose && (await emptiedBranch(sc, tk))
    if (st && !st.merged && !emptied) {
      // 分支上还有没合回原分支的改动：不能标完成，也不能删（删了改动就没了）
      if (tk.resolved) {
        tk.resolved = false
        reportedDone.delete(childId)
        tk.updatedAt = new Date().toISOString()
        const entry = sc.live.get(childId)
        if (entry) entry.rev++
        await sc.store.update(childId, tk)
      }
      return {
        holds: ['unmerged'],
        // 提交停在分离 HEAD 上时再合并一次也合不进去，要先收进分支
        info: st.loose
          ? looseText(tk.worktree!, st.loose)
          : t(
              '这个子对话的独立分支还有没合回原分支的改动（{n} 个提交、{d} 个未提交的文件）：先合并或删除分支，再标记完成',
              {
                n: st.ahead,
                d: st.dirty,
              },
            ),
      }
    }
  }
  // 用户手动点「解决」：先把能停的停掉、把计划收口（见 settleChildForUser），再走完成流转
  if (opts.fromUser) {
    const refused = await settleChildForUser(sc, childId, tk, opened)
    if (refused) return refused
    tk = (await readTask(sc, childId)) ?? tk
  }
  const now = tk
  // 已经置过完成的当作已经上报过：重启后再走一趟时不重复往父对话里刷「已完成」
  const done = now.resolved === true
  const run = await advanceChild(
    childFlowOf(now, {
      background: sc.pendingJobs(childId),
      // 合回了、父对话的测试还没跑完或没通过（已退回修复）：都不能标完成、不能删分支（ADR 0018）。
      // 只在还有独立分支时算：分支被丢弃后没有「合回」这回事了，不能再拿它拦完成（评审 R4）
      parentTest: isolated(now) && (sc.parentTesting(childId, now) || now.child?.wrapRequest?.state === 'test-failed'),
      reported: done || reportedDone.has(childId),
    }),
    {
      complete: () => completeChildOnce(ctx, childId, opened, emptied),
      // 第 5 步：上报父对话，走统一的状态上报（见 reportChild）：说法、计划收口和别的状态变化是同一套
      report: async () => {
        reportedDone.add(childId)
        if (opts.quiet) reportedState.set(childId, reportKey((await readTask(sc, childId)) ?? now, 'done'))
        else await reportChild(ctx, childId)
      },
    },
  )
  // 第 6 步（列表）：父对话列表是从子对话状态派生的，第 5 步已经把父对话推了一版（见 noteParent），
  // 页面收到就重取，不在这里另存一份状态
  return { holds: run.holds, info: run.info }
}

/** 一次合并（git 部分在 worktree-integrate.ts）：失败按谁能修分类，冲突写给子对话，挡路写给父对话 */
export async function integrate(sc: TasksScope, tk: Task, parent: Task): Promise<IntegrateResult> {
  return integrateBranch(await sc.taskDir(parent), tk.worktree!, tk.title)
}
