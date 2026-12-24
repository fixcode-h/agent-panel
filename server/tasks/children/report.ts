import { setChild } from '../../../shared/children/task-child.ts'
import { childSelfDrives, childReport, planStalled, type ConvState } from '../../../shared/task.ts'
import type { Task } from '../../../shared/schema.ts'
import { diagnosisInFlow, diagnosisLeft } from '../../../shared/bug/phase.ts'
import { rejectStop } from '../../../shared/bug/diagnosis.ts'
import { childStatusLetter, fullSummaryAt, reportNextText } from '../../../shared/prompt/letters/child-report.ts'
import { saveToHandoff } from '../inbox-file.ts'
import { planProgressKey } from '../../../shared/drive.ts'
import { MERGE_STALL_REPORTS, nextMergeStall, type MergeStall } from '../../../shared/merge-stall.ts'
import { hasHeld } from '../../exec/delivery.ts'
import { log } from '../../log.ts'
import { inLang } from '../../../shared/i18n.ts'
import { activePlan, holdWait, planProgress, openWork } from '../../../shared/plan/index.ts'
import { isolated } from '../helpers.ts'
import type { TasksScope } from '../scope.ts'
import { letterResult } from '../../../shared/children/letter.ts'
import { childSummaryCards } from '../../../shared/summary/card.ts'
import { freshTask, readTask, turnAgain } from '../read.ts'
import { countedTask } from './unaccepted.ts'
import { blockedSinceRelease, stopFree } from '../../hooks/keep-going.ts'
import type { ChildrenCtx } from './context.ts'
import { childCountsOf, freshChildCounts } from './count.ts'
import { turnEndSince } from '../../../shared/end-turn.ts'
import { awaitingAt } from '../awaiting.ts'
import { nativeTurns } from './review-policy.ts'

/** 子对话的状态上报给父对话（ADR 0005）：去重的键、那封【子对话状态】信、父计划里等它那一步的说明 */

/** 中断时交回的最后一条要求最多带多少字：够父对话认出是哪件事，全文在子对话里 */
const LAST_ASK_MAX = 300

/**
 * 上报去重的键：同一个结论只报一次。「未完成」按计划进度算（每轮结束都报的话，一个子对话来回跑几轮
 * 父对话就收到一串「未完成」，用户报过 20 分钟 13 条）；其余按这一轮算（每次失败、中断都要知道）
 */
export const reportKey = (tk: Task, state: ConvState) => {
  if (state === 'wrapup') return `wrapup|${tk.child?.wrapRequest?.at ?? ''}`
  if (state === 'unfinished') {
    const plan = activePlan(tk)
    return `unfinished|${plan ? planProgressKey(plan) : ''}|${openWork(tk).length}`
  }
  return `${state}|${tk.turnDoneAt}`
}

/**
 * 子对话的状态交给父对话：每轮结束、请求收尾、合并、置完成都走这一个出口（ADR 0005）。
 * 状态只从 childReport（convState）来：父对话收到的说法、父计划里等它那一步的收口、子对话栏是同一个结论。
 * - 还在动（执行中、等结果、等用户回答）：只把父计划那一步的说明改成现在的状态，不刷消息
 * - 未完成、待收尾：那一步继续等，发一条状态（同一状态同一轮只发一次）
 * - 已完成：那一步标完成；失败、中断：那一步退回进行中，都发一条状态
 */
export async function reportChild(ctx: ChildrenCtx, childId: string) {
  const { sc, mergeStalls, reportedState, completing } = ctx
  // 面板正在退出：每个对话都在被停下，这时报「已中断」会在父对话里刷一串、还可能把父对话叫起来；
  // 重启后由恢复流程统一接着做（见 restartUnfinished / 父对话继续时连带恢复子对话）
  if (sc.shuttingDown) return
  // 卡住了、面板正在重启它或找人接手：结论出来前不报中断 / 失败（恢复了照常报，换人接手由那边写信）
  if (sc.childRecovering(childId)) return
  const tk = await countedTask(sc, childId)
  if (!tk?.parentTaskId) return
  // 它完成、失败、没了都可能影响排在它后面的子对话（shared/children/after.ts）：顺带扫一遍
  void sc
    .releaseAfter(tk.parentTaskId)
    .catch((e) => log.warn('task', '检查排在后面的子对话失败', { task: tk.id, error: (e as Error).message }))
  // 父对话正在合并、面板正在收口（停进程、删独立分支的目录）：结果出来时由那边报，这时报「待收尾」「未完成」会让父对话误判
  const closing = () => sc.merging.has(childId) || completing.has(childId)
  if (closing()) return
  const { mergedAt, resolved } = tk
  const jobs = sc.background
    .list(childId)
    .filter((j) => j.state === 'queued' || j.state === 'running')
    .map((j) => j.name)
  // 这一轮结束后还要接着做：排队的要求、面板交过来的消息、刚开好独立分支马上在分支目录里接着做的
  const queued = sc.startQueue.has(childId) || hasHeld(childId)
  const project = isolated(tk) ? await sc.deps.projects.get(tk.projectId) : null
  const unmerged = await sc.childUnmerged(tk, project ?? null)
  // 它下面的孙对话在等用户：报「等你处理」并说清是它的子对话，父对话不会当成它卡住了去催
  const childNeeds = (await childCountsOf(ctx, tk.id)).needs
  // 查 git 的这段时间里父对话正好把它合回、收口了：查到的「没合回」已经过时（目录正在删，读不出来也算没合回），
  // 照着报就成了刚收完又说「还没请你收尾」，父对话被叫起来白跑一轮
  const now = await readTask(sc, childId)
  if (closing() || now?.mergedAt !== mergedAt || !!now?.resolved !== !!resolved) return
  // 排着的消息可能在上面这几步里已经被取走、新的一轮正在启动：最后再看一次，不拿旧的那份报「已完成」
  const facts = { background: jobs, more: queued || turnAgain(sc, tk), unmerged, childNeeds }
  const r = childReport(tk, facts)
  // 给父对话 AI 的那封信固定用中文（提示词不翻译）：界面切成英文时 r.why 是英文，混进去就成了半中半英（复查报告 A3）。
  // 界面上的状态和原因按结构存在消息的 child 上，由页面按当时的语言画，不再从信的正文里解析
  const agentWhy = inLang('zh', () => childReport(tk, facts).why)
  if (r.settle === 'hold') {
    await holdChildWait(sc, tk, r.why).catch((e) =>
      log.warn('task', '更新父对话计划的等待说明失败', { task: tk.id, error: (e as Error).message }),
    )
    if (!r.notify) return
    // 计划没做完就收尾：子对话自己按计划接着做（自驱，nudgePlan），不发消息打扰父对话——父对话收到也只能再催一遍。
    // 同一进度推满了还停在原地，才告诉父对话一次（ADR 0041）
    // 面板会推它的才不报（childSelfDrives）：挂着等待却没东西在跑时不报，它写给父对话的汇报就交不出去
    if (r.state === 'unfinished' && openWork(tk).length && !sc.stuckAfterNudge(tk) && childSelfDrives(tk)) return
  }
  // 面板重启时被停下的：不是出错，重启后由恢复流程接着做，不往父对话里报「已中断」
  if (r.state === 'stopped' && tk.stopReason === 'restart') return
  // 已经换新的子对话接手：换人那封信说过了，不再报「已中断」
  if (r.state === 'stopped' && tk.stopReason === 'replaced') return
  // 还没开始、在等前置子对话合回：父对话派它时就知道，不报「已中断」
  if (r.state === 'stopped' && tk.stopReason === 'after') return
  // 停在没做完的地方是用户放行的（或关掉了「没做完不收尾」）：信里说清，父对话别替用户又把它推起来
  const free = r.state === 'unfinished' ? await stopFree(tk) : ''
  const released = free === 'override' && !blockedSinceRelease(tk)
  // 计划里没有要做的了却停在半路（只剩合回没请收尾、诊断流程没走完）：每停一次都要让父对话知道（带第几次），
  // 不能按「状态没变」吞掉，见 nextMergeStall。面板不会再推它，吞掉的话父对话交回一次、它再停在同一处，两边就一直等着。
  // 用户放行停下的不算次数、只报一次：算进去的话，放行到头以后它真不请收尾，次数已经用完、父对话收不到
  const bugLeft = diagnosisLeft(tk)
  const halfway = r.state === 'unfinished' && !released && !openWork(tk).length && !r.redo
  // 诊断流程还没走到头的不是只剩合回：催它收尾会被门禁退回来
  const mergeOnly = halfway && !bugLeft
  let stall: MergeStall | undefined
  if (halfway) {
    const plan = activePlan(tk)
    const done = plan ? `${plan.id}:${planProgress(tk, plan).done}` : ''
    // 诊断往前走了一步（交了新一版、用户确认了）就是新的一处，重新数
    const d = bugLeft ? tk.bug?.diagnoses?.at(-1) : undefined
    const at = bugLeft ? `${done}|bug:${d ? `${d.version}:${d.status}` : ''}` : done
    stall = nextMergeStall(mergeStalls.get(childId), at, tk.turnDoneAt ?? '')
    mergeStalls.set(childId, stall)
    // 报满了：父对话已经被告知最后一次、按那封信去问用户了，不再叫起它来回催
    if (stall.n > MERGE_STALL_REPORTS) return
  } else mergeStalls.delete(childId)
  // 用户放行停下的和它自己停住的是两个结论：进度没变也要各报一次，不然放行到头以后真卡住了父对话不知道
  // 改动被撤光的又说过一轮才算新的：说完以后进程回收，状态从已完成变成已停止，要说的还是同一句
  const key = r.redo
    ? `redo|${tk.turnDoneAt}`
    : reportKey(tk, r.state) + (stall ? `|${stall.key}|${stall.n}` : '') + (released ? '|released' : '')
  if (reportedState.get(childId) === key) return
  reportedState.set(childId, key)
  // 先取最新的回复：task.summary 要等整次执行收尾才更新，这一轮刚报完成（进程还在、或保活等下一句）时
  // 它还是上一轮的，上报会带着上一轮的结果
  // 这一轮 AI 自己用 message_parent 写的汇报并进这一封当「结果」（ADR 0034：一轮只交一封），没写才取最后一条回复
  // 只带要点（shared/children/letter.ts）：最后一条回复取全文从里面认总结，lastReply 只有开头 300 字、认不出末尾的总结
  const last = [...tk.messages].reverse().find((m) => m.role === 'agent' && m.text.trim())?.text
  const reply = tk.child?.pendingReport?.trim() || last || tk.summary || ''
  // 结果优先用子对话写进它自己计划的总结（ADR 0041：总结写在各自的计划里，是它明确交的，不靠从回复里认）；
  // 计划还没收尾、没写总结时才退回最后的回复
  const plan = tk.plans?.at(-1)
  const src = (plan?.doneAt && plan.summary.trim()) || reply
  // 改动撤光以后收掉的：最后那条回复写的是已经撤掉的东西，带上的话父对话会当成交了
  const dropped = r.settle === 'dropped'
  const brief = letterResult(dropped ? '' : src)
  const summary = brief.text
  // 父对话里由面板自动显示的卡片（父对话不再自己写）：标题取子对话这一轮总结的「类型｜结论」，
  // 点标题跳到子对话里的详细总结；没写总结时为空。卡片只做展示，从回复里画
  const cards = dropped ? [] : childSummaryCards(reply, tk.id)
  // 只剩合回却没请收尾：父对话不能直接 finish_child（要等它请求），点明下一步，免得父对话收到了也不知道该做什么
  // 停了几次：面板自己提醒过一次 submit_merge 的也算上，父对话据此判断要不要换个说法或去问用户
  const stops = stall ? stall.n + (sc.mergeNudged.has(tk.id) ? 1 : 0) : 0
  // 面板提醒不限次数（2026-11-05）：停在这里是它说了卡住、或者连着几次提醒都没动手（空转保护）
  const stuck = sc.stuckAfterNudge(tk)
  const next = reportNextText(
    dropped
      ? { kind: 'dropped' }
      : r.redo
        ? { kind: 'undone', id: tk.id }
        : released
          ? { kind: 'user-released' }
          : mergeOnly
            ? {
                kind: 'merge-only',
                stops,
                nudged: sc.mergeNudged.has(tk.id),
                isolated: isolated(tk),
                last: stall!.n >= MERGE_STALL_REPORTS,
              }
            : r.state === 'unfinished' && (bugLeft || diagnosisInFlow(tk))
              ? {
                  kind: 'diagnosis',
                  id: tk.id,
                  stuck,
                  planless: !openWork(tk).length,
                  rejected: rejectStop(tk),
                  last: !!stall && stall.n >= MERGE_STALL_REPORTS,
                }
              : r.state === 'unfinished'
                ? { kind: 'unfinished', id: tk.id, stuck, off: free === 'off' }
                : r.state === 'stopped' && tk.stopReason === 'user'
                  ? { kind: 'user-stopped' }
                  : r.state === 'failed' || r.state === 'stopped'
                    ? { kind: 'retry', id: tk.id }
                    : null,
  )
  // 中断、失败：没做完的步骤和最后一条要求一起交回（A6），父对话接着派或换人时不用再问一遍
  const broke = r.state === 'stopped' || r.state === 'failed'
  const lastAsk = broke
    ? [...tk.messages]
        .reverse()
        .find((m) => m.role === 'user' && !m.panel)
        ?.text.trim()
    : ''
  // 用户直接在子对话里交代过新要求：不再单独发消息，这封汇报里带上原话
  const text = childStatusLetter({
    left: broke ? openWork(tk).map((x) => `${x.id}「${x.title}」`) : undefined,
    lastAsk: lastAsk ? (lastAsk.length > LAST_ASK_MAX ? `${lastAsk.slice(0, LAST_ASK_MAX)}…` : lastAsk) : undefined,
    title: tk.title,
    id: tk.id,
    why: agentWhy,
    next,
    userDirect: tk.child?.userDirect,
    summary,
    fullAt: summary && brief.cut ? fullAt(tk.parentTaskId, tk.title, src) : undefined,
  })
  await sc.noteParent(
    tk.parentTaskId,
    tk,
    text,
    text,
    r.settle === 'hold' ? undefined : { kind: 'child', ref: tk.id, ok: r.settle !== 'fail', dropped },
    { id: tk.id, title: tk.title, state: r.state, reason: r.reason, result: summary },
    await sc.peerOf(tk, 'child', 'report', r.why, r.state === 'failed'),
    undefined,
    // 没做完停住的要叫起父对话；做完、失败的只在父对话自己停在一半、等着它的时候叫。
    // 其余（中断、用户放行它停的、改动被用户撤光的）只放进收件箱
    r.settle === 'hold'
      ? !!next && r.state === 'unfinished' && !released && !r.redo
      : r.state !== 'stopped' && (await parentStalled(ctx, tk.parentTaskId)),
    cards,
  )
  // 并进去的阶段汇报、用户的原话已经交出去了，下一封不再重复带。
  // 随父对话（或用量上限）停下的那次 noteParent 只改计划、不发（见 noteParent 的 cascaded），留到继续后的那一封
  const sent = !(r.state === 'stopped' && (tk.stopReason === 'parent' || tk.stopReason === 'budget'))
  if (sent) {
    // 交给父对话要等，等的时候它卡住的那一轮可能被放弃、换了一份：清在现在的那份上，不然下一封又带一遍
    const ce = sc.live.get(tk.id)
    const cur = freshTask(sc, tk)
    setChild(cur, { pendingReport: undefined })
    setChild(cur, { userDirect: undefined })
    // 交出去了：等它「交下一封汇报」的对话按这个时间判（shared/conv-watch/conditions.ts 的 report）
    setChild(cur, { reportAt: new Date().toISOString() })
    if (ce) ce.rev++
    else
      await sc.store
        .update(tk.id, cur)
        .catch((e) => log.error('task', '清掉已交出的阶段汇报时写盘失败', { task: tk.id, error: (e as Error).message }))
  }
}

/**
 * 父对话正停在没做完的计划上，名下已经没有在跑的了，计划里又没有步骤挂着等这个子对话：
 * 子对话在跑的时候面板不催父对话（那是在等，见 shared/tasks/awaiting.ts），跑完了就得把它叫起来，不然它停在一半没人接。
 * 用户放行它停的、它自己用 end_turn 交代过的、一轮做完就停的（全能）不叫，信留在收件箱
 */
async function parentStalled(ctx: ChildrenCtx, parentId: string): Promise<boolean> {
  const { sc } = ctx
  const p = await readTask(sc, parentId)
  if (!p || !planStalled(p) || turnEndSince(p)) return false
  if ((await stopFree(p)) || (await nativeTurns(sc, p))) return false
  return !(await awaitingAt(sc, p, 'plan', (id) => freshChildCounts(ctx, id)))
}

/** 摘要截掉的全文存进父对话的交接目录，告诉它去哪读（ADR 0041 第 14 节）；存不了就说在子对话里 */
const fullAt = (parentId: string, title: string, src: string) => {
  try {
    return fullSummaryAt(title, saveToHandoff(parentId, `子对话「${title}」的总结`, src))
  } catch {
    return fullSummaryAt(title, null)
  }
}

/** 子对话还没交付完：父对话计划里等它的那一步继续等，note 写清它现在的状态 */
async function holdChildWait(sc: TasksScope, child: Task, why: string) {
  if (!child.parentTaskId) return
  const entry = sc.live.get(child.parentTaskId)
  const parent = entry?.task ?? (await sc.store.get(child.parentTaskId))
  if (!parent) return
  if (!holdWait(parent, 'child', child.id, why).length) return
  parent.updatedAt = new Date().toISOString()
  if (entry) entry.rev++
  await sc.store
    .update(parent.id, parent)
    .catch((e) => log.warn('task', '更新父对话计划的等待说明失败', { task: parent.id, error: (e as Error).message }))
}
