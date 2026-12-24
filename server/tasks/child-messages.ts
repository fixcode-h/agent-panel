import { setChild } from '../../shared/children/task-child.ts'
import { directToChildNote } from '../../shared/children/direct-note.ts'
import { randomUUID } from 'node:crypto'
import { waitingAfter } from '../../shared/children/after.ts'
import { type DeliveryHow, Task, type PeerFrom, type PeerKind, type TaskMessage } from '../../shared/schema.ts'
import { type ConvState, taskDeleted } from '../../shared/task.ts'
import { steerTask } from '../exec/steering.ts'
import { log } from '../log.ts'
import { taskLog } from './log.ts'
import { t } from '../../shared/i18n.ts'
import {
  activePlan,
  bindWait,
  holdWait,
  releaseParentWait,
  ensureChildStep,
  settleWait,
  syncKids,
  waitNote,
} from '../../shared/plan/index.ts'
import type { PlanWait } from '../../shared/schema.ts'
import { rearmDropped } from '../../shared/resume-kids.ts'
import type { WakeBy } from '../../shared/wake.ts'
import { withStage } from './children/stage-news.ts'
import type { TasksScope } from './scope.ts'
import { DIAG_PARENT_RULE, diagnosisInFlow } from '../../shared/bug/phase.ts'
import { freshTask, readTask } from './read.ts'

/**
 * 交给子对话时最多等它开起来多久：CLI 的工具调用一分钟超时，要在那之前回话（见 sendToChild）。
 * 测试里可以改小
 */
export let SEND_WAIT_MS = 40_000 // 模块状态：常量，加载后不改
export function setSendWaitMs(ms: number) {
  SEND_WAIT_MS = ms
}

/**
 * 父对话给同一个正在执行的子对话接连写信的最短间隔：间隔内再写，信照样交（内容不丢），
 * 回话里提醒它别连着催、等汇报
 */
export const LETTER_GAP_MS = 90_000

/** 正在执行的子对话收到一条时，实际送到了哪里 */
const HOW_TEXT: Partial<Record<DeliveryHow, string>> = {
  wait: '已直接交给子对话，它正在处理',
  steer: '子对话正在执行，已实时送达',
  notes: '子对话正在执行，已实时送达，它执行中会读到',
  'next-node': '子对话正在执行，已实时送达，它接下来的步骤会带上',
}

/**
 * 交给子对话的这条算谁叫的（见 shared/wake.ts 的 WakeBy）：替用户交的回答、父对话交代的（含没合进去退回的）、
 * 面板催它接着做（催计划、催合回：没有 kind），其余是命令和编译、测试的结果
 */
const senderOf = (panel?: TaskMessage['panel'], kind?: PeerKind): WakeBy =>
  kind === 'answer'
    ? 'user'
    : kind === 'build' || kind === 'test'
      ? 'result'
      : kind
        ? 'parent'
        : panel === 'background'
          ? 'background'
          : 'nudge'

const overLimit = (child: Task) => ({
  ok: false,
  info: `这组对话已经用到用量上限，没有让子对话「${child.title}」开新的一轮。告诉用户需要调高项目的用量上限（或由用户自己继续这个子对话），不要换别的子对话重做。`,
})

/** 没叫起来（被停下、到了用量上限）：结果类的已经替它留着，算交到了；催促的算没交出去 */
const notWoken = (child: Task, kind: PeerKind | undefined, by: WakeBy) =>
  kind === 'task'
    ? overLimit(child)
    : {
        ok: by !== 'nudge',
        info:
          by === 'nudge'
            ? `子对话「${child.title}」停着，没有催它`
            : `子对话「${child.title}」停着，没有叫它起来：这条已经记进它的对话，它下次继续时会看到。`,
      }

/**
 * 父子之间的通知：子对话状态变化写进父计划 / 收件箱（noteParent）、用户直接对子对话说的要求、新要求进计划、父对话交给子对话（sendToChild）。
 */
export function createChildMessages(sc: TasksScope) {
  /** 子对话 id → 父对话上一次给它交代任务的时间（见 LETTER_GAP_MS）。只在内存里，重启后从头算 */
  const lastLetter = new Map<string, number>()
  /**
   * 子对话正在执行、父对话刚给它写过信又写：实测父对话 2 分钟给同一个子对话写了 5 封，子对话每封都要停下来回。
   * 不拦下这封（可能真有新要求），只在回话里说清它在处理、别催；排到这一轮之后的会和前一封合成一轮（holdForNextTurn）
   */
  const letterGap = (id: string, running: boolean) => {
    const now = Date.now()
    const prev = lastLetter.get(id)
    lastLetter.set(id, now)
    if (!running || prev === undefined || now - prev >= LETTER_GAP_MS) return ''
    return `。你 ${Math.max(1, Math.round((now - prev) / 1000))} 秒前刚给它写过信，它正在处理：不要连着催，等它汇报（做完、提问、出错或停下面板都会推给你）；有新要求就攒成一封再发`
  }
  /**
   * 父对话的聊天里记一条系统消息并放进收件箱：它正在执行就实时交给它。
   * settle：父对话计划里有步骤在等这个子对话时，按结果标完成或退回进行中，并马上让父对话处理（空闲就开一轮），不放进收件箱干等
   * onlyIfWaiting：只有计划里真的在等它时才说一声。子对话每跑完一轮都走这里收口，没在等它时不能往父对话里刷消息
   */
  async function noteParent(
    parentId: string,
    from: Task,
    body: string,
    inboxText = body,
    settle?: { kind: PlanWait['kind']; ref: string; ok: boolean; dropped?: boolean; onlyIfWaiting?: boolean },
    /** 子对话的状态上报：带上是谁、什么状态（行右边写状态，点开能跳到子对话） */
    child?: { id: string; title: string; state: ConvState; reason?: string; result?: string },
    /** 发件对话：父对话里画成一行「接收消息」 */
    peer?: PeerFrom,
    /** 停下时独立分支里还有没提交的改动：父对话里那一行直接写几个文件、目录在哪，并给「继续」 */
    worktree?: TaskMessage['worktree'],
    /** 父对话得动手的上报（例如子对话只剩合回却没请收尾）：计划里没等它也叫起父对话，不只放进收件箱 */
    wake = false,
    /** 面板在父对话里自动画出的子对话总结卡（见 shared/summary/card.ts 的 childSummaryCards） */
    summaryCards?: TaskMessage['summaryCards'],
  ) {
    const parent = await readTask(sc, parentId)
    if (!parent) {
      // 交回失败：父对话没了，这份上报（计划和状态）没地方记。和「子对话这一轮失败」区分开，日志上单独一条
      log.warn('task', '子对话的上报没能交给父对话：找不到父对话', { from: from.id, parent: parentId })
      return
    }
    const mark = settle?.dropped ? 'dropped' : undefined
    const hit = settle ? settleWait(parent, settle.kind, settle.ref, settle.ok, undefined, mark) : []
    // 子对话的上报顺带把计划和名下子对话对齐：只在备注里写了「等 xxx」、没挂上等待的步骤也跟着收口
    if (child && syncKids(parent, await sc.planKids(parent.id))) {
      parent.updatedAt = new Date().toISOString()
      const e = sc.live.get(parent.id)
      if (e) e.rev++
      if (settle?.onlyIfWaiting && !hit.length) await sc.store.update(parent.id, parent).catch(() => {})
    }
    if (settle?.onlyIfWaiting && !hit.length) return
    // 子对话是跟着父对话一起停下的（用户停止、归档父对话时 closeChildren 记成 parent）：这是父对话自己做的事，
    // 告诉它没有用（ADR 0034）。只改计划那一步的状态，不写进对话流、不进收件箱；父对话继续时由面板连带拉起（ADR 0032）。
    // 用量上限停下整棵树（budget）同理：顶层对话里已经写了为什么停，逐个子对话再报一遍「已中断」只会把父对话叫起来超限多跑
    const cascaded = child?.state === 'stopped' && (from.stopReason === 'parent' || from.stopReason === 'budget')
    if (cascaded) {
      if (hit.length) {
        parent.updatedAt = new Date().toISOString()
        const e = sc.live.get(parent.id)
        if (e) e.rev++
        await sc.store.update(parent.id, freshTask(sc, parent)).catch(() => {})
      }
      return
    }
    const text = waitNote(hit) + body
    // 叫不叫由 wakeConv 里的闸门判（shared/wake.ts）：用户亲手停下、因用量上限停下、核对收成「已中断」的父对话，
    // 或者整棵树已经超限，都不叫起来，走下面记进收件箱，用户点「继续执行」时一起处理
    if (hit.length || wake) {
      const entry = sc.live.get(parent.id)
      parent.updatedAt = new Date().toISOString()
      if (entry) entry.rev++
      await sc.store.update(parent.id, parent).catch(() => {})
      try {
        const how = await sc.wakeConv(parent.id, text, {
          by: 'child',
          drop: true,
          panel: 'child',
          ...(child && { child }),
          ...(peer && { peer }),
          ...(worktree && { worktree }),
          ...(summaryCards?.length && { summaryCards }),
        })
        if (how !== 'hold') return
      } catch (e) {
        // 父对话这会儿被别的操作占着：退回收件箱，它下一轮开始时一起处理
        log.warn('task', '计划步骤等的结果没能马上交给父对话', { task: parent.id, error: (e as Error).message })
        sc.alertOn(parent.id, 'delivery', t('子对话的结果没能马上交给这个对话，已放进收件箱，下一轮会处理'))(e)
      }
    }
    const msg: TaskMessage = {
      id: randomUUID(),
      role: 'system',
      agentId: '',
      step: '',
      text,
      tools: [],
      // 父对话里画成一行「接收消息」（像一次工具调用），点开看全文
      panel: 'child',
      ...(child && { child }),
      ...(peer && { peer }),
      ...(worktree && { worktree }),
      ...(summaryCards?.length && { summaryCards }),
      at: new Date().toISOString(),
    }
    // 父对话正在执行：实时交给它；交不了的记进收件箱，父对话下一轮开始时一起处理
    const entry = sc.live.get(parent.id)
    // 正在被停下的不插话：CLI 马上就退，插进去等于没说
    const how = entry?.task.working && !entry.stop ? await steerTask(entry.task, text, msg).catch(() => false) : false
    // 写进「现在」的那一份：等的时候父对话可能停下、又开始执行，卡住被面板放弃的那一份已经不算数了，
    // 写进去父对话永远收不到这个子对话的回报
    const target = freshTask(sc, parent)
    if (!how) {
      // 同一个子对话的汇报父对话还没读，新的来了就替换掉旧的：收件箱里每个子对话只留最新一封，
      // 对话流里旧的那行变淡、写「已被新的汇报取代」（ADR 0034）。提问、回答不替换
      const report = !!child && peer?.kind === 'report'
      if (report) {
        const old = target.inbox.filter((x) => x.from === from.id && x.report)
        if (old.length) {
          target.inbox = target.inbox.filter((x) => !old.includes(x))
          for (const o of old) {
            const m = o.mid ? target.messages.find((x) => x.id === o.mid) : undefined
            if (m?.peer) m.peer = { ...m.peer, superseded: true }
          }
        }
      }
      target.messages.push(msg)
      target.inbox.push({
        from: from.id,
        title: from.title,
        text: inboxText,
        at: msg.at,
        mid: msg.id,
        ...(report && { report: true }),
      })
    }
    target.updatedAt = new Date().toISOString()
    const now = sc.live.get(parent.id)
    if (now) now.rev++
    // 父对话空闲时也要马上落盘，否则页面刷新后看不到子对话的回报
    await sc.store
      .update(parent.id, target)
      .catch((e) => log.warn('task', '回报父对话失败', { error: (e as Error).message }))
  }

  /**
   * 用户直接在子对话里发了消息：父对话计划里挂一步等这个子对话（和父对话 send_to_conversation 同一套，
   * 计划已结束就重开、没有能挂的一步就补一步），那一步写明「你直接交代了新要求」，不往父对话流里发消息。
   * 不挂的话子对话做完上报时父对话计划里没人在等它，上报只进收件箱，父对话收不到这个子对话的结果（用户报过）。
   * 父对话不用转交：子对话自己更新计划、自己做，做完由 reportChild 收口那一步并叫起父对话，汇报里带上用户的原话
   */
  async function trackUserToChild(child: Task, text: string, fromParent = false) {
    if (!child.parentTaskId) return
    const entry = sc.live.get(child.parentTaskId)
    const parent = entry?.task ?? (await sc.store.get(child.parentTaskId))
    if (!parent || taskDeleted(parent)) return
    const now = new Date().toISOString()
    rearmDropped(parent, child.id, now)
    const at = ensureChildStep(parent, child.id, child.title, now)
    const wait = at ? bindWait(parent, at, { kind: 'child', ref: child.id, label: child.title }, now) : ''
    // 这一轮重新算一次状态：上一次「已完成」的上报不能挡住这次做完后的上报
    sc.reportedState.delete(child.id)
    // 不再给父对话发「用户直接交代」的消息（ADR 0034）：这是状态不是信。父计划那一步写明你直接交代了新要求，
    // 要求原文记在子对话上，下一封汇报里带给父对话
    const brief = text.trim().replace(/\s+/g, ' ')
    if (wait || at) holdWait(parent, 'child', child.id, `你直接交代了新要求：${brief.slice(0, 80)}`, now)
    // 在父对话输入框上点了「发给…」：用户是在父对话页上发的，父对话里记一行发去了哪（只是给人看的记录，不交给父对话的 CLI）
    if (fromParent) parent.messages.push(directToChildNote(child, text, randomUUID(), now))
    parent.updatedAt = now
    if (entry) entry.rev++
    await sc.store.update(parent.id, parent)
    // 记在「现在」的那一份上：发消息时子对话已经被拉起来了，执行器落盘用的是 live 里那份
    const ce = sc.live.get(child.id)
    const target = ce?.task ?? (await sc.store.get(child.id)) ?? child
    setChild(target, { userDirect: brief.slice(0, 600) })
    if (ce) ce.rev++
    else await sc.store.update(child.id, target)
  }

  /**
   * 记下「最近一次带新要求性质的输入」（见 ADR 0020）：下一轮提示里会要求对话先判计划要不要改。
   * 用户消息、父对话交代的任务算；面板自己的推送（后台命令结果、子对话状态上报、催促）不算——
   * 那些对应的步骤面板已经自动推进过了，再要求「先判计划」只会让对话每轮都被追问。
   */
  function notePlanInput(tk: Task, skip = false, now = new Date().toISOString()) {
    if (skip) return false
    const plan = activePlan(tk)
    if (!plan) return false
    plan.lastInputAt = now
    // 新的输入要重新提醒一次（上一次输入已经提醒过的话）
    plan.inputNotedAt = ''
    return true
  }

  /**
   * 把一条消息交给子对话：它正在执行就实时送达，空闲就直接开新的一轮。
   * 父对话的 send_to_conversation 和面板自己推的编译结果都走这里
   */
  async function sendToChild(
    parentId: string,
    id: string,
    message: string,
    /** 面板自己推的结果（后台命令、合并编译）：对话里显示成 AI 回复里的一行，不是用户消息 */
    panel?: TaskMessage['panel'],
    /**
     * 父对话发来的是哪一类（交代任务、回答、收尾结果、编译结果）：子对话里画成「接收消息」，不当成用户说的话。
     * 不给时是面板自己的消息（后台命令结果、催合并），照旧画成面板的一行
     */
    kind?: PeerKind,
    failed = false,
    /** 父对话转述时附的用户原话（send_to_conversation 的 quote）：记进 peer，子对话的诊断报告算成用户说的话 */
    said?: PeerFrom['said'],
  ): Promise<{ ok: boolean; info: string }> {
    const child = await readTask(sc, id)
    if (!child || child.parentTaskId !== parentId) return { ok: false, info: '找不到这个子对话' }
    if (child.imported) return { ok: false, info: sc.READONLY }
    // 还在等前置子对话合回、没开始过的：父对话交了消息就是要它现在开始（shared/children/after.ts）
    if (kind === 'task' && waitingAfter(child)) {
      const parent = await readTask(sc, parentId)
      if (parent) return sc.startAfterNow(parent, child, message)
    }
    const by = senderOf(panel, kind)
    // 父对话交代任务、整棵树却已经超限：先判再动手（下面会改子对话的计划），免得「父对话被叫醒→交回子对话→子对话超限停下→
    // 上报又叫醒父对话」一直转下去。子对话自己的停下原因不挡（交回被停下的子对话就是重试的做法）。
    // 别的来源由 wakeConv 里的闸门判；用户在父对话里回答子对话的提问（answer）是用户自己的操作，不挡
    const running = sc.runningConv(id)?.task.status === 'running'
    const hold = kind === 'task' && !running ? await sc.holdWake(child, { fromAbove: true }) : undefined
    if (hold) {
      taskLog(id, '叫醒', { by, how: 'hold', hold, kept: false })
      return overLimit(child)
    }
    // 父对话回话了：子对话计划里在等父对话安排修复的那一步退回进行中，让它重跑验证（见 releaseParentWait）。
    // 不在跑的子对话先落盘，下面 wakeConv 从盘上读
    if (kind && releaseParentWait(child).length) {
      const e = sc.live.get(id)
      if (e) e.rev++
      else await sc.store.update(child.id, child)
    }
    const parent = kind ? await readTask(sc, parentId) : undefined
    // 父对话发给在走诊断流程的子对话：交出去照旧，回话里再提醒一次只有用户能确认（摸底报告第 1 条）。
    // 用户在父对话里答的提问（answer）是用户自己的话，不提醒
    const diagRule = kind && kind !== 'answer' && diagnosisInFlow(child) ? `\n${DIAG_PARENT_RULE}` : ''
    // 回答是「用户的决定：」换行再写答案：标题里接成一行
    const subject = kind === 'answer' ? message.replace(/：\n/, '：') : message
    const base = parent && kind ? await sc.peerOf(parent, 'parent', kind, subject, failed) : undefined
    const peer = base && said?.length ? { ...base, said } : base
    const body = kind === 'task' ? await withStage(sc, child, message) : message
    const meta = {
      by,
      // 父对话交代的没叫起来：回话里已经说清了，不替它留着；催促到时会再算
      drop: kind === 'task' || by === 'nudge',
      ...(panel ? { panel } : {}),
      ...(peer && { peer }),
    }
    if (running) {
      // 和人工输入走同一套投递：能交给 CLI 就马上实时送达，交不出去就等这一轮结束后接着处理
      const how = await sc.wakeConv(id, body, meta)
      if (how === 'hold') return notWoken(child, kind, by)
      return {
        ok: true,
        info: `「${child.title}」${HOW_TEXT[how] ?? '子对话正在执行，这一轮结束后会自动处理这条'}${kind === 'task' ? letterGap(id, true) : ''}${diagRule}`,
      }
    }
    // 等它真的开起来再回话：起不来（CLI 没装、独立分支重建失败……）要把错误交回给发消息的一方。
    // 以前是发出去就不管、先回「已交给」，父对话以为它在做，它其实没起来（用户要求起不来必须报错）。
    // 上一轮刚结束、还在收尾时执行位还占着：wakeConv 记进对话排到下一轮，收尾过了那一步就由它补开，消息不能丢
    // 限时：子对话上一轮收尾慢（等 CLI 退出、删独立分支）时不能让父对话的工具调用一直挂着——
    // CLI 的工具调用一分钟就超时，父对话以为没送到又重发一遍。过了时限先回话，后面起不来照样在子对话里报警告
    if (kind === 'task') letterGap(id, false)
    const woke = sc.wakeConv(id, body, meta)
    let timer: ReturnType<typeof setTimeout> | undefined
    const late = new Promise<'late'>((r) => {
      timer = setTimeout(() => r('late'), SEND_WAIT_MS)
      timer.unref?.()
    })
    try {
      const how = await Promise.race([woke, late])
      if (how === 'hold') return notWoken(child, kind, by)
      if (how === 'late') {
        void woke.catch((e) => {
          log.error('task', '子对话没能开始执行', { task: id, error: (e as Error).message })
          sc.alertOn(id, 'panel', t('这个子对话没能开始执行'), 'error')(e)
        })
        log.warn('task', '交给子对话时它还在收尾上一轮，先回话', { task: id, waitMs: SEND_WAIT_MS })
        return {
          ok: true,
          info: `子对话「${child.title}」上一轮还在收尾，这条已交给它，收尾完会自动开始处理，不用重发。起不来时会在子对话里报警告${diagRule}`,
        }
      }
    } catch (e) {
      const why = (e as Error).message
      log.error('task', '子对话没能开始执行', { task: id, error: why })
      sc.alertOn(id, 'panel', t('这个子对话没能开始执行'), 'error')(e)
      return {
        ok: false,
        info: `子对话「${child.title}」没能开始执行：${why}。它确实起不来时，可以另建一个子对话接手它的活（派单里写明接手的是「${child.title}」）。`,
      }
    } finally {
      clearTimeout(timer)
    }
    void (async () => {
      await sc.live.get(id)?.done
    })().catch((e) => {
      log.error('task', '子对话执行出错', { task: id, error: (e as Error).message })
      sc.alertOn(id, 'panel', t('执行这个子对话时出错'), 'error')(e)
    })
    return { ok: true, info: `已交给子对话「${child.title}」，它在后台执行${diagRule}` }
  }

  return { noteParent, notePlanInput, sendToChild, trackUserToChild }
}
