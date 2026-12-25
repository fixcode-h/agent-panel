import type { PlanStep, PlanWait, StopReason, Task } from './schema.ts'
import { activePlan, FAIL_PREFIX, isSettled, leftSteps, rollUp, setStatus, WRAP_UP } from './plan/index.ts'
import { askFirst, askFirstText, followed, HEARD_TEXT, isAskFirst, justHeard } from './plan/ask-first.ts'
import { settleItem, STOPPED_NOTE } from './plan/settle.ts'
import { stopReasonText, taskDeleted } from './task.ts'
import { unreadHelpers } from './run/stops.ts'

// 放在单独的文件里：shared/task.ts、shared/plan/index.ts 都快到行数上限（scripts/file-caps.json）

/** 父对话继续时要看的子对话字段 */
export type ResumeKid = Pick<Task, 'id' | 'title' | 'stopReason' | 'child'>

/** 被连带打断、父对话继续时要接着做的停止原因：父对话停的、面板重启、卡住重开、核对时收口、整棵树到了用量上限 */
const AGAIN: StopReason[] = ['parent', 'restart', 'stalled', 'lost', 'budget']

/**
 * 父对话计划里等这个子对话的都已经收成「成功」，没有还在等、也没有失败的：父对话已经收下它的结果。
 * 之后它又被父对话的停止连带打断（比如正在回父对话的一句话），活本身已经交了，继续时不能让它从头再做一遍。
 * 被连带停下时等它的那一步保持「等待中」（ADR 0042，见 childReport 的 settle），所以这里不会把没交付的误判成已交付
 */
export function kidAccepted(parent: Pick<Task, 'plans'>, kidId: string): boolean {
  const plan = parent.plans?.at(-1)
  const waits = (plan?.steps ?? [])
    .flatMap((s) => [s, ...s.children])
    .flatMap((x) => x.waits)
    .filter((w) => w.kind === 'child' && w.ref === kidId)
  return waits.length > 0 && waits.every((w) => w.state === 'ok')
}

/**
 * 父对话继续时，停着的子对话分三类（实测报告问题 3）：
 * - resume：被连带打断、活还没交的，由面板拉起来接着做；
 * - userStopped：用户单独停掉的，那是用户明确的「先别动」，不拉、也不让父对话自动重派，在续接说明里列出来问用户；
 * - skipped：已经请父对话收尾（待收尾）或父对话已经收下结果的，不拉，免得把做完的事再做一遍。
 * kids 只传已停止、没收尾、没归档删除、没在执行的子对话（调用方先筛）
 */
export function sortStoppedKids<K extends ResumeKid>(parent: Pick<Task, 'plans'>, kids: K[]) {
  const out = { resume: [] as K[], userStopped: [] as K[], skipped: [] as K[] }
  for (const k of kids) {
    if (k.stopReason === 'user') out.userStopped.push(k)
    else if (!k.stopReason || !AGAIN.includes(k.stopReason)) continue
    else if (waitingWrap(k) || kidAccepted(parent, k.id)) out.skipped.push(k)
    else out.resume.push(k)
  }
  return out
}

/**
 * 首页「全部继续」（面板重启后，实测报告问题 18）能拉起哪些对话：只拉顶层的。
 * 子对话由父对话继续时连带拉起（上面的 sortStoppedKids 跳过用户停掉的、已交付的），这里再拉一遍就会重复拉起，
 * 用户单独停掉的子对话也会被推翻。只认停止原因是「面板重启」的：重启后用户继续过、又自己停掉的，
 * 或者已经做完的都不再列
 */
export function restartResumable(
  task: Pick<Task, 'parentTaskId' | 'imported' | 'archived' | 'resolved' | 'status' | 'stopReason' | 'deletedAt'>,
): boolean {
  if (task.parentTaskId || task.imported || task.archived || task.resolved || taskDeleted(task)) return false
  return (task.status === 'stopped' || task.status === 'failed') && task.stopReason === 'restart'
}

/** 已经请父对话收尾、在等父对话合并或跑测试：子对话这边没有活了。测试没通过退回修的（test-failed）还要它接着改，不算 */
function waitingWrap(k: ResumeKid) {
  const s = k.child?.wrapRequest?.state
  return s === 'requested' || s === 'merging' || s === 'testing'
}

/** 续接说明里补的几行：没拉起来的子对话分别为什么没拉、父对话该怎么对待 */
export function kidsSkipNote(userStopped: ResumeKid[], skipped: ResumeKid[]): string[] {
  const names = (list: ResumeKid[]) => list.map((k) => `「${k.title}」（id ${k.id}）`).join('、')
  const lines: string[] = []
  if (userStopped.length)
    lines.push(
      `- 用户单独停掉的子对话：${names(userStopped)}。这是用户的决定，不是失败：面板没有拉起它们，不要自动交回、重派或另建子对话重做；在回复里告诉用户它们还停着，问要不要一起继续。`,
    )
  if (skipped.length)
    lines.push(
      `- 已经交付或在等你收尾的子对话没有重新拉起：${names(skipped)}。它们的活已经交了，不要让它们重做；请过收尾的按收尾请求用 finish_child 处理。`,
    )
  return lines
}

/**
 * 对话被打断后点「继续执行」：交给 CLI 的那句话前面写清这是续接、中断时还有哪些没跑完。
 * 以前只把最后一条要求原样再发一遍：模型不知道自己被打断过，要么从头重做，要么不知道还有子任务、工作流没跑完；
 * 父对话也不知道面板已经把子对话拉起来了，又另建一个子对话重做（用户报过）。
 * resumed：面板这次连带拉起来的子对话标题；failed：没能拉起来的（父对话据此另建子对话接手，ADR 0032）
 */
export function resumeNote(
  task: Pick<Task, 'stopReason' | 'steps' | 'runs' | 'flowRun'> & {
    plans?: Task['plans']
    stoppedJobs?: Task['stoppedJobs']
  } & Partial<Pick<Task, 'messages' | 'turns'>>,
  resumed: string[] = [],
  failed: { id: string; title: string; error: string }[] = [],
): string {
  // 面板自己接着跑的（到点、重启后）、失败后重试的，计划还停在「先问用户」、或者用户刚回了话还没照着动：不能叫它接着做计划
  const ask = askFirst(task)
  const how = ask
    ? `计划${askFirstText(ask)}这次只是把没跑完的上一轮跑完，用户还没说接下来怎么办：只把上一轮没说完的话说完，已经问过了就这样结束这一轮。下面要是还列着没跑完的，也等他回话再处理。`
    : justHeard(task)
      ? HEARD_TEXT
      : '先看计划里没做完的步骤接着做，已经完成的不要重做。'
  const lines = [
    `（面板说明：上一轮${task.stopReason ? `${stopReasonText(task.stopReason)}` : '被中断了'}，现在在原来的会话里接着做。${how}）`,
  ]
  if (resumed.length)
    lines.push(
      `- 一起中断的子对话已经由面板拉起来接着做：${resumed.map((x) => `「${x}」`).join('、')}。不用另建子对话重做，等它们的结果；要补充就 send_to_conversation 交给它们。`,
    )
  if (failed.length)
    lines.push(
      `- 没能拉起来的子对话：${failed.map((k) => `「${k.title}」（id ${k.id}，${k.error.split('\n')[0].slice(0, 120)}）`).join('、')}。` +
        '计划里等它的那一步已退回进行中；需要的话另建子对话接手（它原来的改动还在它的目录 / 分支里），不要干等它的结果。',
    )
  // 被打断的子任务由面板在原来那条记录、原来的会话里接着跑（ADR 0042，见 run-stops.ts 的 resumePausedHelpers）
  const helpers = task.steps.filter((s) => s.slot === 'sub' && s.interrupted && s.status === 'pending')
  if (helpers.length)
    lines.push(
      `- 中断时没跑完的子任务已经由面板在原来的会话里接着跑：${helpers.map((s) => `「${s.title}」（id ${s.id}）`).join('、')}。不要重新派，结果会照常交回给你；不需要了就用 stop_subtask 终止。`,
    )
  const unread = unreadHelpers(task)
  if (unread.length)
    lines.push(
      `- 中断前已经做完的子任务：${unread.map((s) => `「${s.title}」（id ${s.id}）`).join('、')}，结果可能还没交到你手上。没看过的用 wait_results（ids 写上面的编号）取，不要重新派。`,
    )
  // 工作流运行由面板自己接着跑，走不到这里；剩下的是升级前在对话里 start_plan 起的老运行
  const runs = task.flowRun ? [] : (task.runs ?? []).filter((r) => r.status === 'stopped' || r.status === 'running')
  if (runs.length)
    lines.push(
      `- 中断时没跑完的工作流（升级前在这个对话里启动的）：${runs.map((r) => `「${r.workflowName || r.workflowId}」`).join('、')}。它不会接着跑：计划里绑着它的那一步已退回进行中，没做完的部分在对话里接着做；要按工作流从头再跑，交给父对话决定。`,
    )
  const jobs = task.stoppedJobs ?? []
  if (jobs.length)
    lines.push(
      `- 中断时一起停掉的后台命令：${jobs.map((j) => `「${j.name}」（${j.command.split('\n')[0].slice(0, 120)}）`).join('、')}。它们不会再推回结果，不要等；还需要结果就用 run_background 重新启动，不需要了就在计划里把等它的那一步改掉。`,
    )
  return lines.join('\n')
}

/**
 * 结果又会来了（子对话被拉起来接着做，或者终止过的工作流运行又接着跑）：父计划里等它、已经收成没成功的等待改回「等待中」，
 * 做完时结果才对得上、父对话才会被叫醒（ADR 0042）。那一步因为它退回「需要修复」、标成跳过、停在「先问用户」的，也改回等待中；
 * 子对话改动撤光收掉了（dropped）、又接着做的也一样，不然它重做完、合回了，父计划还写着「不再重做」；
 * 整份计划因为跳过了它而收起的，重新打开。返回有没有改动（调用方据此落盘）
 */
export function rearmWait(
  parent: Pick<Task, 'plans'>,
  kind: PlanWait['kind'],
  ref: string,
  now = new Date().toISOString(),
): boolean {
  const mine = (w: PlanWait) => w.kind === kind && w.ref === ref && (w.state === 'failed' || !!w.dropped)
  const last = parent.plans?.at(-1)
  // 收起的计划只认「用户结束了它（不要它了）、别的都做完了」这一种；Agent 自己提前结束的（还留着没做完的步骤）不替它重开
  const closed =
    !!last?.doneAt &&
    !leftSteps(last).length &&
    last.steps.some((s) => [s, ...s.children].some((x) => x.waits.some((w) => mine(w) && (w.stopped || w.dropped))))
  const plan = activePlan(parent) ?? (closed ? last : undefined)
  if (!plan) return false
  let changed = false
  for (const step of plan.steps) {
    let touched = false
    for (const item of [...step.children, step]) {
      // 同一步别的结果都做成了、已经算完成的：没交的那个不再挂回去
      const hit = item.waits.filter((w) => mine(w) && !(w.dropped && item.status === 'done'))
      if (!hit.length) continue
      const ended = hit.some((w) => w.stopped)
      const again = ended || hit.some((w) => w.dropped)
      for (const w of hit) [w.state, w.stopped, w.dropped] = ['waiting', undefined, undefined]
      changed = touched = true
      // 停点是为被结束的那次挂的：没有别的还等用户定，就一起撤
      if (ended && !item.waits.some((w) => w.stopped)) item.waits = item.waits.filter((w) => !isAskFirst(w))
      if (ended) followed(plan, now)
      // 已经做完的不动；跳过的只有因为用户结束了它、不要它了才改回来，Agent 自己决定不做的照旧
      if (item.status === 'done' || (item.status !== 'running' && !again)) continue
      if (item.waits.some((w) => w.state === 'failed' && !w.stopped)) continue
      // 「需要修复」「用户结束了」是收口时面板写上的：又在等它了，这句说明也就过时了
      const wrap = (item as PlanStep).wrapUp
      if (item.note.startsWith(FAIL_PREFIX) || item.note.startsWith(STOPPED_NOTE))
        item.note = wrap ? WRAP_UP[wrap].note : ''
      setStatus(item, 'waiting', now)
      settleItem(item, now)
    }
    if (!touched || !step.children.length) continue
    // 主步骤原先也因为「需要修复」退回了进行中、或者因为子步骤都收完了而完成：跟着回到等待中（rollUp 只把「待做」改成等待中）
    const waiting = step.children.some((c) => c.status === 'waiting')
    if (
      (step.status === 'running' || (isSettled(step.status) && waiting)) &&
      !step.children.some((c) => c.status === 'running')
    )
      setStatus(step, 'waiting', now)
    rollUp(step, now)
  }
  if (!changed) return false
  if (plan.doneAt && leftSteps(plan).length) [plan.doneAt, plan.reopenedAt] = ['', now]
  plan.updatedAt = now
  return true
}

/**
 * 收掉的子对话又收到消息接着做：原来等它的那一步恢复等它，不另外补一步。step 是父对话交代时点名的那一步。
 * 没有因为收掉而跳过的一步、已经挂在别的没做完的步骤上、点名的是别的步骤时什么都不动：不然同一个子对话挂两步，做完两步都打勾
 */
export function rearmDropped(parent: Pick<Task, 'plans'>, kidId: string, step = ''): boolean {
  const steps = (parent.plans?.at(-1)?.steps ?? []).flatMap((s) => [s, ...s.children])
  const on = steps.filter((x) => x.waits.some((w) => w.kind === 'child' && w.ref === kidId))
  const gone = on.filter((x) => x.waits.some((w) => w.ref === kidId && w.dropped))
  if (!gone.length || (step && !gone.some((x) => x.id === step))) return false
  if (on.some((x) => !gone.includes(x) && !isSettled(x.status))) return false
  return rearmWait(parent, 'child', kidId)
}

/** 子对话重新跑起来了（父对话继续时连带拉起，或者用户直接继续它） */
export const rearmKidWait = (parent: Pick<Task, 'plans'>, kidId: string, now?: string) =>
  rearmWait(parent, 'child', kidId, now)
