import { setChild } from '../../../shared/children/task-child.ts'
import { randomUUID } from 'node:crypto'
import { type PeerFrom, type Task, type TaskMessage } from '../../../shared/schema.ts'
import { type ChildHold } from '../../../shared/task.ts'
import { steerTask } from '../../exec/steering.ts'
import { markChildWrapUp } from '../../../shared/plan/index.ts'
import { log } from '../../log.ts'
import { cutTurnChanges } from '../../turn/changes.ts'
import { cutKept } from '../../turn/keep/ledger.ts'
import { isolated } from '../helpers.ts'
import type { IntegrateResult } from '../../exec/worktree-integrate.ts'
import type { FinishResult, MergeCtx } from './context.ts'
import { markMergedTurns } from './merged-turns.ts'
import { parentMergedLetter } from '../../../shared/prompt/letters/wrap.ts'

/**
 * 合并成功（共用目录的子对话是父对话验收通过）：只更新分支状态（「已在「dev」里」）和计划最后一步，不等于这个子对话做完了。
 * 还在一轮里的把结果交给它，等这一轮结束再按 childFlowOf 收口；已经停下的马上试一次，
 * 计划、后台命令、提问还没完就保留独立分支（见 advanceChildTo）。返回收口的结果（还在一轮里时为空）
 */
export async function childMerged(
  ctx: MergeCtx,
  childId: string,
  text: string,
  opts: { quiet?: boolean; peer?: PeerFrom } = {},
): Promise<{ holds: ChildHold[]; info: string } | undefined> {
  const { sc } = ctx
  const entry = sc.live.get(childId)
  const msg: TaskMessage = {
    id: randomUUID(),
    role: 'system',
    agentId: '',
    step: '',
    text,
    tools: [],
    panel: 'build',
    ...(opts.peer && { peer: opts.peer }),
    at: new Date().toISOString(),
  }
  // 收下的是现在这个样子，先断开再告诉它：它收到后可能马上接着改。独立分支的看分支上还有什么没合回，用不着断开
  // 时间也取这一刻：下面交给它要等，等的时候它又改的得算收下以后的
  const at = new Date().toISOString()
  if (entry && !isolated(entry.task)) await cutTurnChanges(childId, at)
  const steered = entry?.task.working ? await steerTask(entry.task, text, msg).catch(() => false) : false
  // 交给它要等 CLI 收下，等的时候卡住的那一轮可能被放弃、换了一份：记在现在的那份上，不然合回了却没标记
  const saving = sc.store.edit(childId, (tk) => {
    // 计划最后一步的收尾（合回、验收）由面板标完成：计划做完才走得到完成那一步
    markChildWrapUp(tk, 'done', isolated(tk) ? '已合回父对话所在的分支' : '父对话已验收')
    // 收尾请求办完了：合进去之后它就不再是「待收尾」（要清掉的写 undefined，不用 delete）。
    // accepted：现在收不了口的（还在一轮里、后台命令没跑完），之后一轮结束时凭它接着收（turn-end.ts）。
    // 独立分支看分支合没合回就知道，共用目录没有别的地方记着「已经验收过」
    setChild(tk, { wrapRequest: undefined, accepted: true, unaccepted: undefined })
    if (!steered) tk.messages.push(msg)
    // mergedAt：排在它后面的子对话按这个时间判断能不能开始（shared/children/after.ts）
    return { plans: tk.plans, child: tk.child, messages: tk.messages, mergedAt: at }
  })
  const now = sc.live.get(childId)
  if (now) now.rev++
  const tk = await saving
  if (!tk) return undefined
  // 不是 git 的项目：验收以后又改了什么按留底里每一步的时间认，这一轮没结束的从这里断开
  await cutKept(tk.id, tk.mergedAt ?? tk.updatedAt).catch((err) =>
    log.warn('task', '验收时没断开留底', { task: tk.id, error: (err as Error).message }),
  )
  // 父对话的分支现在已经带着它的提交：排在它后面的子对话可以开始了，独立分支从这里开
  if (tk.parentTaskId)
    void sc
      .releaseAfter(tk.parentTaskId)
      .catch((e) => log.warn('task', '启动排在后面的子对话失败', { task: tk.id, error: (e as Error).message }))
  if (sc.live.get(childId)?.task.working) return undefined
  return sc.advanceChildTo(childId, opts)
}

/**
 * 合回成功之后（ADR 0018 的第二、三段）：有范围为 parent 的步骤就交给父对话测试队列，跑完才收尾；
 * 没有就直接 childMerged 收口。返回给父对话的工具结果
 */
export async function afterMerged(
  ctx: MergeCtx,
  parent: Task,
  tk: Task,
  req: NonNullable<NonNullable<Task['child']>['wrapRequest']>,
  r: IntegrateResult,
): Promise<FinishResult> {
  const { sc } = ctx
  // 父对话测试没过、计划没做完的，分支还要留着接着改：合回去的几轮先记上
  await markMergedTurns(sc, tk.id)
  // 范围为 parent 的步骤（ADR 0018 / 0020）：合回后由面板在这儿跑，跑完才让子对话收尾。
  // 不能先 childMerged：那一步会标完成、清 wrapRequest、收口删分支，父对话测试还没跑就没得修了
  const parentSteps = await sc.parentTestStepsOf(tk)
  if (parentSteps.length) {
    await sc.startParentTests(tk, parentSteps)
    return {
      ok: true,
      info: [
        `已把子对话「${tk.title}」合回：${r.info}`,
        `合回还没收尾：它范围为「全量，合并后由父对话跑」的步骤（${parentSteps.map((s) => s.name).join('、')}），面板现在在你的目录里按顺序跑，一次只跑一个（和编译共用一条队）。结果直接回传给子对话：通过才标完成、删分支；失败会退回给它修，它再合并时这些步骤会全部重跑。你不用自己跑，也不用转述结果。`,
        req.build
          ? `这是 UE 项目：编译仍按 ADR 0004 由你调用 request_build 申请（children 写 ["${tk.id}"]），和这批测试共用独占队。`
          : '',
      ]
        .filter(Boolean)
        .join('\n'),
    }
  }
  const done = await childMerged(ctx, tk.id, parentMergedLetter(r.info), {
    quiet: true,
    peer: await sc.peerOf(parent, 'parent', 'merge', `已合回原分支：${r.info}`),
  })
  const finished = !!done && !done.holds.length
  return {
    ok: true,
    info: [
      `已把子对话「${tk.title}」合回：${r.info}`,
      finished
        ? '它的计划收尾步骤已标完成，子对话已结束，独立目录和分支已删除。'
        : `它的计划收尾步骤已标完成；${done ? `还差：${done.info}` : '它这一轮还没结束'}，收口后面板自动结束它并删除独立分支。`,
      req.build
        ? `这是 UE 项目：改动已经进了你的目录，现在调用 request_build 编译（children 写 ["${tk.id}"]），编译结果面板会转给它。`
        : '',
    ]
      .filter(Boolean)
      .join('\n'),
  }
}
