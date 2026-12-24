import type { Task, TaskMessage, ToolUse } from './schema.ts'
import type { EndTurnRecord } from './turn-end.ts'
import { PANEL_TOOL_RE, panelToolIn, panelToolName } from './panel-tools.ts'
import { activePlan, openWork, waitingDeep } from './plan/index.ts'
import { askFirst, askFirstText, justHeard } from './plan/ask-first.ts'
import { panelWrap } from './wrap-up.ts'
import { stepApplies } from './test-steps.ts'
import { doneEvidence, gateFiles, verifyGateError, type GateStep, type TurnExtra } from './done-evidence.ts'
import { phaseOf, revOf } from './bug/phase.ts'
import { getCli } from './clis.ts'
import { editedSince } from './review/edited-since.ts'
import { undoneSince } from './turn/undone.ts'

/**
 * 一轮怎么结束（设计稿 docs/openspec/changes/end-check-signal/design-v2.md）：
 * - Agent 做完了调用 end_turn（outcome: done），做不下去调用 end_turn（outcome: blocked，need 写缺什么）；
 * - 面板只认这次调用（Task.turnEnds）和工具调用记录，不读回复文字（硬规则，ADR 0041、0049）；
 * - 面板的提醒（结束前钩子拦住、一轮结束后补发）不再画进对话，只在「状态」里列出来、计次数；
 * - 提醒不限次数，只有空转保护：连续 SPIN_MAX 次提醒之间一个工具都没调，就停下来交给用户。
 * 判断和显示都用这一份，服务端的钩子、兜底提醒和界面、状态诊断口径一致
 */

export const END_TURN_TOOL = 'end_turn'

/** 连续几次提醒之间都没调工具就算空转：面板停止提醒，留警告给用户（不限制正在推进的对话） */
export const SPIN_MAX = 3

/** end_turn 的返回文字开头：界面按它分辨这次调用被拒了还是记成了卡住（面板自己写的固定标记，不是模型的文字） */
export const END_REJECTED = '【没有结束】'
export const END_BLOCKED = '【已记下卡点】'
/** 只差等结果的步骤：不算做完也不算被拒，这一轮结束等结果推回 */
export const END_WAITING = '【在等结果】'

/**
 * 这条工具调用是不是面板自己的工具（end_turn、set_plan、get_status……）：各家 CLI 报上来的写法不同
 * （裸名字、mcp__panel__x、记成「MCP · panel · x」），按名字和标题一起认，同 isEndTurnTool
 */
export function isPanelTool(x: Pick<ToolUse, 'name' | 'label'>) {
  return !!(panelToolName(x.name ?? '') || PANEL_TOOL_RE.test(`${x.name ?? ''} ${x.label}`))
}

/** 只看、不动手的工具类别：读文件、搜索、看网页 */
const LOOK_KINDS: readonly ToolUse['kind'][] = ['read', 'search', 'web']
/** 动手的工具类别：跑命令、改文件（哪个工具名算哪一类由 CLI 定义的 toolNames 决定，见 shared/hooks/index.ts 的 toolKindOf） */
const ACT_KINDS: readonly ToolUse['kind'][] = ['run', 'edit']

/** 只读的一次调用（读文件、搜索、看网页） */
export function isLookTool(x: Pick<ToolUse, 'name' | 'label' | 'kind'>) {
  return !isPanelTool(x) && LOOK_KINDS.includes(x.kind)
}

/**
 * 动手的一次调用（跑命令、改文件）：收尾自检（server/tasks/before-end.ts）和一轮结束后的补问（server/exec/turn-info.ts）
 * 判断「做了多少、可能做了一半」都用这一个。更新待办、加载技能这类不算：做得多不多看的是真动手的次数
 */
export function isActTool(x: Pick<ToolUse, 'name' | 'label' | 'kind'>) {
  return !isPanelTool(x) && ACT_KINDS.includes(x.kind)
}

/**
 * CLI 自己的工具（面板工具以外的任何一次调用，含没登记类别的新工具）：判断「问过以后有没有接着做」用它，
 * 不按类别清单数。以前只数 run / edit / read / search，Windows 上的 PowerShell 被记成 other，
 * 问过以后跑了 3 条命令也算没接着做，就放行了（用户 2026-11-05 报）
 */
export function isCliTool(x: Pick<ToolUse, 'name' | 'label'>) {
  return !isPanelTool(x)
}

/** 这条工具调用是不是 end_turn（各家 CLI 报上来的名字写法不同，同 fold.ts 的 wrapTool） */
export function isEndTurnTool(x: Pick<ToolUse, 'name' | 'label'>) {
  const n = panelToolName(x.name ?? '') || panelToolIn(`${x.name ?? ''} ${x.label}`)
  return n === END_TURN_TOOL
}

/** 这次 end_turn 记成了「做完了」：没被拒、不是 blocked */
export function endTurnDone(x: Pick<ToolUse, 'name' | 'label' | 'input' | 'output' | 'failed'>) {
  if (!isEndTurnTool(x) || x.failed) return false
  const out = x.output ?? ''
  if (out.startsWith(END_REJECTED) || out.startsWith(END_BLOCKED) || out.startsWith(END_WAITING)) return false
  return !/"outcome"\s*:\s*"blocked"/.test(x.input ?? '')
}

/** 面板的提醒：结束前钩子拦住的记录（hook）和一轮结束后补发的提醒（nudge） */
export const isReminder = (m: Pick<TaskMessage, 'panel'>) => m.panel === 'hook' || m.panel === 'nudge'

/**
 * 这一轮的起点：最近一条交给它的输入（用户、父对话、面板推回的结果）的下标。
 * 面板提醒、设置说明（note）、警告行和派出子任务的记录不算输入
 */
export function inputIndex(msgs: Pick<TaskMessage, 'role' | 'panel'>[]) {
  for (let i = msgs.length - 1; i >= 0; i--) {
    const m = msgs[i]
    if (m.role === 'agent' || isReminder(m)) continue
    if (m.role === 'system' && (!m.panel || m.panel === 'note')) continue
    return i
  }
  return -1
}

/** 这条输入以来 Agent 用 end_turn 交代过的结束（最近一次）；没交代过返回 undefined */
export function turnEndSince(tk: Pick<Task, 'messages' | 'turnEnds'>): EndTurnRecord | undefined {
  const i = inputIndex(tk.messages)
  const from = i >= 0 ? tk.messages[i].at : ''
  const last = tk.turnEnds?.at(-1)
  return last && last.at >= from ? last : undefined
}

/** 这条输入以来，连续几次提醒之间一个工具都没调（end_turn 不算）：到 SPIN_MAX 就是空转 */
export function idleReminders(msgs: Pick<TaskMessage, 'role' | 'panel' | 'tools'>[]) {
  let n = 0
  for (const m of msgs.slice(inputIndex(msgs) + 1)) {
    if (isReminder(m)) n++
    else if (m.role === 'agent' && m.tools.some((x) => !isEndTurnTool(x))) n = 0
  }
  return n
}

/**
 * 子对话该请收尾却还没请：计划只剩收尾那一步（别的都做完了），或者没列计划但改过文件。
 * 已经请过、已经提醒过（nudged）、被收下的不算；返回原因，不该拦返回空。只看计划和改动清单，不跑 git
 */
export function mergeOwedOf(
  tk: Pick<Task, 'parentTaskId' | 'resolved' | 'child' | 'plans' | 'steps' | 'changes'> &
    Partial<Pick<Task, 'messages' | 'worktree'>>,
  nudged: boolean,
): string {
  if (!tk.parentTaskId || tk.resolved || tk.child?.wrapRequest || nudged) return ''
  // 父对话已经合回 / 收下：合进去时面板清掉 wrapRequest、把收尾步骤标完成、计划随之收起，
  // 这时再按「没列计划但改过文件」算会让它把已经合进去的改动重新请一次收尾（用户 2026-11-05 报：
  // 子对话被提醒「你还没请父对话收尾」，又开一份计划、再交一次，父对话只好再收一次）
  if (!activePlan(tk) && tk.plans?.at(-1)?.steps.some((s) => panelWrap(s.wrapUp) && s.status === 'done')) return ''
  // 改动被用户撤光了、之后又没动过文件（只回答了几句话）：没有要收的。逼它请了收尾，父对话一收就成了交付过
  const { messages = [], child } = tk
  const undone = undoneSince(tk)
  if (undone && !editedSince({ messages, child }, undone)) return ''
  const plan = activePlan(tk)
  if (plan) {
    const wrapOpen = plan.steps.some((s) => panelWrap(s.wrapUp) && s.status !== 'done')
    return wrapOpen && !openWork(tk).length ? 'plan-wrap-left' : ''
  }
  // 没列计划的没有收尾步骤可看，看收下的标记；收下以后又改了的，一轮结束时再看（server/tasks/children/turn-end.ts）
  if (!tk.changes.length || tk.child?.accepted) return ''
  // 完成以后又被叫起来、只回答了几句话的不算：以前交付过的改动还在清单里（shared/children/unaccepted.ts 的 settledAt）
  const since = tk.child?.settledAt
  return since && tk.messages && !editedSince({ messages: tk.messages, child: tk.child }, since)
    ? ''
    : 'changed-no-plan'
}

/**
 * end_turn 能不能记下：done 时计划还有没做完的步骤、子对话改了文件没请收尾，就拒绝并说明（不算结束）。
 * 只看计划和改动清单。返回给 Agent 的文字不翻译
 */
export function endTurnCheck(
  tk: Pick<Task, 'parentTaskId' | 'resolved' | 'child' | 'plans' | 'steps' | 'changes'> &
    Partial<Pick<Task, 'messages' | 'worktree' | 'bug' | 'inlineEdit'>>,
  outcome: string,
  need: string,
  /** 项目打开了「改了代码要跑过测试步骤才能结束」时传项目的测试步骤（见 shared/done-evidence.ts） */
  gate?: { steps: GateStep[] },
  /** 工具调用之外的材料：命令改的文件、插件工具报的改动和验证（服务端现取，见 server/exec/turn-extra.ts） */
  extra?: TurnExtra,
): { ok: boolean; info: string; end?: Omit<EndTurnRecord, 'at'> } {
  if (outcome !== 'done' && outcome !== 'blocked')
    return { ok: false, info: `${END_REJECTED}outcome 只能是 done（做完了）或 blocked（做不下去）` }
  if (outcome === 'blocked') {
    if (!need.trim()) return { ok: false, info: `${END_REJECTED}need 写清缺什么、需要谁做什么才能继续` }
    const approved = approvedDiagnosisBlock(tk)
    if (approved) return { ok: false, info: approved }
    return {
      ok: true,
      info: `${END_BLOCKED}面板会把卡点告诉用户，等用户回复再接着做。不用再写什么，这一轮直接结束。`,
      end: { outcome, need: need.trim().slice(0, 2000) },
    }
  }
  const inline = openInlineEdit(tk)
  if (inline) return { ok: false, info: inline }
  const left = openWork(tk)
  // 停在「先问用户」：不能按「计划没做完」拒绝，那句话是叫它接着做后面的步骤（推送、合并）
  const ask = left.length ? askFirst(tk) : undefined
  if (ask)
    return {
      ok: true,
      info: `${END_WAITING}计划${askFirstText(ask)}已经问了就这样结束这一轮，用户回话会推给你，到时按他说的做。这次不算做完。`,
    }
  // 没做完的步骤都在等结果（后台命令、子对话、子任务）：不算拒绝，告诉它这一轮就这样结束、结果出来面板会推回。
  // 以前这里按「计划没做完」拒绝，模型看到「没有结束」会再去查一遍进度（2026-12-11 实跑导出）
  if (left.length && left.every(waitingDeep))
    return {
      ok: true,
      info: `${END_WAITING}计划里没做完的 ${left.length} 步都在等结果，这一轮直接结束，不用再调用工具；结果出来面板会推回给你，到时接着做。这次不算做完。`,
    }
  // 用户刚在停点上回了话、它还没动过计划：多半只是答了一句。拒绝的话等于叫它接着做后面的步骤
  const heard = left.length > 0 && !!justHeard(tk)
  if (left.length && !heard)
    return {
      ok: false,
      info: `${END_REJECTED}计划还有 ${left.length} 步没做完（${left
        .slice(0, 3)
        .map((s) => `「${s.title}」`)
        .join(
          '、',
        )}）：接着做，或用 set_plan 标成跳过并写明原因，再调用 end_turn；在等结果的步骤不用 end_turn，直接结束这一轮等结果推回来。`,
    }
  if (mergeOwedOf(tk, false))
    return {
      ok: false,
      info: `${END_REJECTED}你还没请父对话收尾：按「验证」跑通后调用 submit_merge，它就是这个子对话的结束，不用再调用 end_turn。`,
    }
  // 完成依据只看这一轮（这条输入之后）的工具调用；拦不拦看项目设置，不开只记下、卡片上标出来
  const msgs = tk.messages ?? []
  const turn = msgs.slice(inputIndex(msgs) + 1)
  const evidence = doneEvidence(turn, gate?.steps, extra)
  const gateErr = gate
    ? verifyGateError(evidence, gate.steps, {
        ...gateFiles(turn, extra),
        applies: gateApplies,
      })
    : ''
  if (gateErr) return { ok: false, info: `${END_REJECTED}${gateErr}` }
  if (heard)
    return {
      ok: true,
      info: `${END_WAITING}这一轮就这样结束，计划里没做完的步骤留着，不算做完；用户下一句会推给你。他刚才要是让你接着做，就先用 set_plan 把要做的那一步标成进行中，接着做，不要停在这里。`,
      end: { outcome, evidence },
    }
  return {
    ok: true,
    info: '已结束这一轮。前面的回复已经说清了就不用再写；没说的用一句话补上，不要重复总结。',
    end: { outcome, evidence },
  }
}

/** 拒绝「就地改动还没收尾」时带的记号：同一轮只拒一次 */
const INLINE_OPEN = '就地改动还没收尾'

/**
 * 就地改动开着就说做完了（摸底报告第 6 条）：快速检查和轻评审是 end_inline_edit 的门禁，这里提醒一次去走完。
 * 同一轮只拒一次：评审没过、决定交给子对话时还能结束，这一轮结束时面板自动收并告诉用户没走完检查
 */
function openInlineEdit(tk: Partial<Pick<Task, 'messages' | 'inlineEdit'>>): string {
  if (!tk.inlineEdit) return ''
  const msgs = tk.messages ?? []
  const told = msgs
    .slice(inputIndex(msgs) + 1)
    .some((m) => m.tools?.some((x) => isEndTurnTool(x) && (x.output ?? '').includes(INLINE_OPEN)))
  if (told) return ''
  return `${END_REJECTED}${INLINE_OPEN}：跑项目里标「快速」的检查、派一次轻评审，通过后调用 end_inline_edit（它会告诉你还差什么）。评审没过、要交给子对话时，说明原因后再调用一次 end_turn。`
}

/** 拒绝「诊断报告已确认还说等确认」时带的记号：同一轮只拒一次，第二次照常记下卡点 */
const DIAG_APPROVED = '诊断报告已经确认了'

/**
 * 最新一版诊断报告用户已经确认（还没到验证）却要以「做不下去」结束：多半是确认在这一轮里才到、模型没看到状态变了，
 * 照着之前的「等你确认」结束，之后没人叫醒它（摸底报告第 5 条）。只看报告状态，不读 need 写了什么；
 * 同一轮只拒一次，确实卡在别的事上的再调一次就照常记下
 */
function approvedDiagnosisBlock(tk: Partial<Pick<Task, 'messages' | 'bug'>>): string {
  const d = tk.bug?.diagnoses?.at(-1)
  if (d?.status !== 'approved' || phaseOf(d) === 'verify') return ''
  const msgs = tk.messages ?? []
  const told = msgs
    .slice(inputIndex(msgs) + 1)
    .some((m) => m.tools?.some((x) => isEndTurnTool(x) && (x.output ?? '').includes(DIAG_APPROVED)))
  if (told) return ''
  return `${END_REJECTED}${DIAG_APPROVED}：第 ${revOf(d)} 版用户已在报告上点了确认，按确认的方案接着做，不用再等确认。确实卡在别的事上（不是等确认），再调用一次 end_turn(blocked) 写清缺什么。`
}

/** 门禁的步骤对这批改动适不适用：老数据、单测只给名字和命令的按「总是执行」算（shared/test-steps.ts 的 stepApplies） */
export const gateApplies = (s: GateStep, files: string[]) =>
  stepApplies({ appliesTo: s.appliesTo ?? [], scope: s.scope ?? 'always', command: s.command }, files)

/** 记一次结束：最近的在最后，只留最近 50 条 */
export function pushTurnEnd(tk: Pick<Task, 'turnEnds'>, end: Omit<EndTurnRecord, 'at'>, at = new Date().toISOString()) {
  tk.turnEnds = [...(tk.turnEnds ?? []).slice(-49), { ...end, at }]
}

/** 对话里被隐藏的那段文字：end_turn(done) 之后的那一次输出，原文留给「状态」里看 */
export interface HiddenText {
  id: string
  at: string
  text: string
}

/**
 * 这条回复的 CLI 是不是把最终答复放在所有工具调用之后（CLI 定义的 features.finalAfterTools，例如 Codex）。
 * 旧消息没记 run 时按对话的 CLI 算
 */
const finalAfterTools = (m: Pick<TaskMessage, 'run'>, cli?: string) =>
  !!getCli(m.run?.cli || cli || '')?.finalAfterTools

/**
 * end_turn 之后的这段文字要不要照常显示：CLI 报了性质（phase）就按它，最终答复显示、过程说明照旧藏；
 * 没报的（旧消息、旧版本）按 CLI 定义的 finalAfterTools
 */
const keepAfterEnd = (m: Pick<TaskMessage, 'run' | 'phase'>, cli?: string) =>
  m.phase ? m.phase === 'final' : finalAfterTools(m, cli)

/**
 * 对话里显示的消息：面板提醒不画、end_turn 这一行不画，end_turn(done) 之后的那一次输出也不画
 * （用户 2026-11-05：允许它说一句收尾，但默认隐藏，免得总结后面再跟一句「我已经完成了」）；
 * 提醒之后只有思考、还没动手的那条也先不画。
 * 只按位置判断（在 end_turn 之后、下一条输入之前的第一段文字），不看写了什么。
 * 最终答复本来就在工具调用之后的 CLI（features.finalAfterTools，Codex）例外：end_turn 之后那段就是给用户的答复，照常显示，
 * 藏掉的话整段答复都看不到，对话像是说到一半就停了（2026-12-11 Codex 实跑导出）。cli 是对话的 CLI，旧消息没记 run 时用
 */
export function visibleMessages(msgs: TaskMessage[], cli?: string): { msgs: TaskMessage[]; hidden: HiddenText[] } {
  const out: TaskMessage[] = []
  const hidden: HiddenText[] = []
  let after = false
  // 面板提醒（收尾自检）之后还没动手、也没写字：这时只有思考，多半是想着调 end_turn 收尾，
  // 先不画，免得思考过程闪一下又随 end_turn 一起藏掉（用户 2026-11-22 报）；动了手或写了字再照常显示
  let reminded = false
  for (const m of msgs) {
    if (isReminder(m)) {
      reminded = true
      continue
    }
    if (m.role !== 'agent') {
      if (m.role === 'user' || (m.panel && m.panel !== 'note')) after = reminded = false
      out.push(m)
      continue
    }
    if (reminded && !m.tools.length && !m.text.trim()) continue
    reminded = false
    const ends = m.tools.filter(isEndTurnTool)
    if (!ends.length && !after) {
      out.push(m)
      continue
    }
    // 一条消息里工具在前、文字在后（server/exec/runner.ts）：这条里有 end_turn(done)，它的文字就是之后的那次输出；
    // 这条没有文字时，下一条只有文字的消息才是。中间又动了手的，之后照常显示
    const done = ends.some(endTurnDone)
    const others = m.tools.filter((x) => !isEndTurnTool(x))
    // 位置上算「之后的那次输出」；最终答复（见 keepAfterEnd）照常显示。end_turn 那条没字时下一条接着按位置判断
    const afterEnd: boolean = done || (after && !others.length)
    const hide: boolean = afterEnd && !keepAfterEnd(m, cli)
    if (hide && m.text.trim()) hidden.push({ id: m.id, at: m.at, text: m.text })
    after = afterEnd && !m.text.trim()
    const next = { ...m, tools: others, ...(hide ? { text: '' } : {}) }
    if (next.tools.length || next.text.trim() || (!hide && next.thinking?.trim())) out.push(next)
  }
  return { msgs: out, hidden }
}

/** 「状态」里那张「面板提醒」卡片的一行 */
export interface TrailItem {
  at: string
  kind: 'hook' | 'nudge' | 'end'
  /** 交给 Agent 的提醒原文（kind 为 hook / nudge） */
  text?: string
  /** 提醒之后到下一次提醒或这一轮的下一条输入之间调了几次工具（end_turn 不算） */
  tools?: number
  outcome?: EndTurnRecord['outcome']
  need?: string
  /** end_turn(done) 之后被隐藏的那次输出 */
  hidden?: string
}

/** 按时间列出面板提醒和 Agent 的结束交代（最近的在最后），「状态」弹窗用 */
export function panelTrail(
  tk: Pick<Task, 'messages' | 'turnEnds'> & Partial<Pick<Task, 'cli'>>,
  limit = 30,
): TrailItem[] {
  const items: TrailItem[] = []
  let cur: TrailItem | undefined
  for (const m of tk.messages) {
    if (isReminder(m)) {
      cur = { at: m.at, kind: m.panel === 'hook' ? 'hook' : 'nudge', text: m.text, tools: 0 }
      items.push(cur)
    } else if (m.role === 'agent') {
      if (cur) cur.tools! += m.tools.filter((x) => !isEndTurnTool(x)).length
    } else if (m.role === 'user' || (m.panel && m.panel !== 'note')) cur = undefined
  }
  const { hidden } = visibleMessages(tk.messages, tk.cli)
  const ends = tk.turnEnds ?? []
  ends.forEach((e, i) => {
    // 隐藏的那段在这次结束和下一次结束之间（消息的时间是开始写的时候，可能比 end_turn 早几秒，所以从上一次结束算起）
    const from = ends[i - 1]?.at ?? ''
    const to = ends[i + 1]?.at ?? '\uffff'
    const h = e.outcome === 'done' ? hidden.find((x) => x.at > from && x.at < to) : undefined
    items.push({ at: e.at, kind: 'end', outcome: e.outcome, need: e.need, hidden: h?.text })
  })
  return items.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0)).slice(-limit)
}
