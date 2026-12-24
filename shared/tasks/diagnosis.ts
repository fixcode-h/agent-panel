/**
 * 「为什么停在这里」：会话栏最上面那块「状态」的内容。
 *
 * 面板其实一直知道对话停住的原因（在等哪个子对话、哪条后台命令、哪个提问，计划还剩几步、面板推过没有），
 * 用户以前只看到「等待你的下一条消息」，要翻对话、翻子对话栏才能拼出来。这里把这些事实收成一句标题 + 几行明细，
 * 判定全部复用已有的那几处（convState、childState、childStale、openPlan、stopReasonText），不另写一套。
 */
import { t } from '../i18n.ts'
import { activePlan, needsFix, openPlan, openWork, planProgress } from '../plan/index.ts'
import { pendingAction, waitedText } from '../user-action.ts'
import type { Task, TaskJob, TaskMessage } from '../schema.ts'
import {
  childActivity,
  childActivityText,
  childAutoAskWaiting,
  childFacts,
  childStale,
  childState,
  childWaitText,
  convActive,
  convState,
  convStateText,
  lastFailureNote,
  runRunning,
  stopReasonText,
  taskGone,
  timeAgo,
  type ChildEntry,
  type ConvState,
} from '../task.ts'
import { diagnosisLeft } from '../bug/phase.ts'
import { unacceptedFiles, unacceptedText } from '../children/unaccepted.ts'
import { askFirst } from '../plan/ask-first.ts'
import { needsRedo } from '../turn/undone.ts'
import { helperRunning } from './helpers.ts'
import { stateWord, type StateWord } from './word.ts'

export type DiagTone = 'accent' | 'warning' | 'danger' | 'subtle' | 'success'

export interface DiagItem {
  /** 明细的种类：界面按它选图标 */
  kind: 'child' | 'helper' | 'job' | 'workflow' | 'ask' | 'api' | 'plan' | 'nudge' | 'branch' | 'hint'
  text: string
  /** 第二行的补充（多久没输出、正在做哪一步）；可以为空 */
  detail?: string
  tone: DiagTone
  /** 点了能打开的子对话 */
  taskId?: string
}

export interface Diagnosis {
  state: ConvState
  /** 一句话：现在是什么情况 */
  headline: string
  tone: DiagTone
  items: DiagItem[]
}

type DiagTask = Pick<
  Task,
  | 'status'
  | 'working'
  | 'steps'
  | 'messages'
  | 'plans'
  | 'requests'
  | 'child'
  | 'resolved'
  | 'stopReason'
  | 'worktree'
  | 'parentTaskId'
  | 'apiWait'
  | 'awaitingUser'
> & {
  runs?: Task['runs']
  /** 运行时的几项（CLI 存活、后台命令、名下子对话计数）：页面从服务端给的 live 补进来（shared/live/task-live.ts） */
  cliAlive?: boolean
  jobs?: TaskJob[]
  childrenWorking?: number
  childrenNeeds?: number
  /** 名下工作流运行：在跑的、等你确认的个数（见 TaskFactsInput.runsWorking） */
  runsWorking?: number
  runsNeeds?: number
  archived?: boolean
  deletedAt?: string
  userActions?: Task['userActions']
  /** 问过 git 的独立分支情况（页面从 /worktrees 拿）：记录上的 state 只写面板走过的动作，合回了也常常还是 active */
  branch?: { baseBranch: string; merged: boolean; emptied?: boolean; unreadable?: string }
  bug?: Task['bug']
  mergedAt?: string
}

/** 面板推它接着做计划的那条消息（见 server/tasks/drive.ts 的 nudgePlan）：开头固定 */
const NUDGE_HEAD = '【面板】你的计划才做了'

/** 最近一次「面板推它接着做」：在最后一条 Agent 回复之后才算还没被回应 */
function lastNudge(messages: TaskMessage[]): { at: string; answered: boolean } | undefined {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]
    if (m.text.startsWith(NUDGE_HEAD)) {
      const answered = messages.slice(i + 1).some((x) => x.role === 'agent' && (x.text.trim() || x.tools.length))
      return { at: m.at, answered }
    }
  }
  return undefined
}

/**
 * 这个对话为什么是现在这个样子。children 是名下的子对话（/children 的摘要，没有就传空数组），
 * now 可注入（测试用）
 */
export function diagnoseTask(task: DiagTask, children: (ChildEntry & { title: string })[] = [], now = Date.now()) {
  const busyKids = children.filter((c) => convActive(childState(c)))
  const { branch } = task
  // 没查到合没合回的照旧算没合回（不能当成合回了），但说法要照实写；还没问到时按记录算
  const unmerged =
    !!task.parentTaskId && task.worktree?.state === 'active' && !(branch && !branch.unreadable && branch.merged)
  // 顶层对话的列表状态（taskState）不看计划；这里要说清「计划没做完就停了」，所以按子对话那套事实算（childFacts），
  // 独立分支没合回只对子对话算
  // 名下子对话在等你（childNeeds）也要算进来：以前漏了它，标题栏写「子对话等你处理」、这里却写「这一轮说完了」（分析稿 U2）
  const facts = {
    ...childFacts(task, {
      background: task.jobs?.filter((j) => !j.service).length ?? 0,
      unmerged,
      childNeeds: task.childrenNeeds ?? 0,
    }),
    children: busyKids.length || (task.childrenWorking ?? 0),
    // 名下工作流运行（不是子对话）：在跑算等结果，等你确认算等你处理，和侧栏、标题栏同一口径
    workflow: runRunning(task) || (task.runsWorking ?? 0) > 0,
    runNeeds: task.runsNeeds ?? 0,
  }
  const state = convState(facts)
  // 短词按同一份事实取（shared/tasks/word.ts）：标题和状态不会各说各的
  const word = stateWord({ ...facts, request: task.requests[0]?.kind })
  const items: DiagItem[] = []

  // 等你处理的排最前：不处理它就不会往下走
  const asking = task.child?.parentAsks?.length ?? 0
  if (asking) items.push({ kind: 'ask', text: t('{n} 个提问等你回答', { n: asking }), tone: 'warning' })
  if (task.requests.length)
    items.push({ kind: 'ask', text: t('{n} 项操作等你确认', { n: task.requests.length }), tone: 'warning' })
  // 等你操作：写清在等什么、等了多久，下一行是跳过时它会怎么做（用户才敢点跳过）
  const act = pendingAction(task)
  if (act)
    items.push({
      kind: 'ask',
      text: t('在等你操作：{title}，已等 {took}', { title: act.title, took: waitedText(act, now) }),
      detail: act.fallback ? t('跳过的话：{fallback}', { fallback: act.fallback }) : '',
      tone: 'warning',
    })

  if (task.apiWait)
    items.push({
      kind: 'api',
      text: t('排队等 API「{api}」空出并发名额', { api: task.apiWait.api }),
      detail: task.apiWait.ahead ? t('前面还有 {n} 个', { n: task.apiWait.ahead }) : t('下一个就是这里'),
      tone: 'subtle',
    })

  // 在等的子对话：多久没输出按 childStale 标黄 / 标红，面板自动问过的也说清
  for (const c of busyKids) {
    const st = childState(c)
    const level = childStale({ working: c.working, wait: c.waiting, lastActivityAt: c.lastActivityAt }, now)
    const quiet =
      level && c.lastActivityAt
        ? t('已 {n} 分钟没有新输出', { n: Math.max(1, Math.round((now - Date.parse(c.lastActivityAt)) / 60000)) })
        : ''
    const asked = childAutoAskWaiting(c) ? t('已自动询问，等回复') : ''
    const plan = c.plan ? t('计划 {done}/{total}', { done: c.plan.done, total: c.plan.total }) : ''
    items.push({
      kind: 'child',
      text: c.title,
      detail: [convStateText(st), childWaitText(c.waiting), plan, quiet, asked].filter(Boolean).join(' · '),
      tone: level === 'stale' ? 'danger' : level ? 'warning' : st === 'needs' ? 'warning' : 'accent',
      taskId: c.id,
    })
  }

  const helpers = task.steps.filter(helperRunning)
  if (helpers.length)
    items.push({
      kind: 'helper',
      text: t('子任务：{list}', { list: helpers.map((s) => s.title).join(t('、')) }),
      tone: 'accent',
    })
  for (const j of task.jobs ?? [])
    items.push({
      kind: 'job',
      text: t('后台命令：{name}', { name: j.name || j.command }),
      detail:
        j.state === 'queued' ? t('排队中') : j.startedAt ? t('已运行 {ago}', { ago: timeAgo(j.startedAt, now) }) : '',
      tone: 'accent',
    })
  if (runRunning(task) || task.runsWorking) items.push({ kind: 'workflow', text: t('工作流运行中'), tone: 'accent' })
  if (task.runsNeeds)
    items.push({ kind: 'ask', text: t('{n} 个工作流等你确认', { n: task.runsNeeds }), tone: 'warning' })

  // 计划：还剩几步、下一步做什么；面板推过它之后还停着要标出来（ADR 0032）
  const open = openPlan(task)
  const plan = activePlan(task)
  if (open && plan) {
    const left = openWork(task)
    const fix = left.find(needsFix)
    const cur = planProgress(task, plan).current?.step
    const next = fix ?? cur ?? left[0]
    items.push({
      kind: 'plan',
      text: t('计划 {done}/{total}', { done: open.done, total: open.total }),
      detail: next ? (fix ? t('要修：{step}', { step: next.title }) : t('下一步：{step}', { step: next.title })) : '',
      tone: fix ? 'warning' : 'subtle',
    })
    const nudge = !task.working ? lastNudge(task.messages) : undefined
    if (nudge && state !== 'running')
      items.push({
        kind: 'nudge',
        text: nudge.answered ? t('面板推过它接着做，回应后又停下了') : t('面板推过它接着做，还没有回应'),
        detail: timeAgo(nudge.at, now),
        tone: 'warning',
      })
  }

  if (unmerged && !task.child?.wrapRequest && state === 'unfinished' && !undoneOnly(task))
    items.push({
      kind: 'branch',
      text: branch?.unreadable
        ? t('没查到合没合回「{branch}」：{why}', {
            branch: branch.baseBranch || t('原分支'),
            why: branch.unreadable,
          })
        : t('独立分支里的改动还没合回父对话'),
      tone: 'warning',
    })
  const left = state === 'unfinished' ? unacceptedFiles(task) : 0
  if (left) items.push({ kind: 'branch', text: t('{n} 个改过的文件还没请父对话验收', { n: left }), tone: 'warning' })

  const { headline, tone } = headlineOf(task, state, word)
  // 停住了、用户能做什么：一句提示，放最后
  const hint = hintOf(task, state)
  if (hint) items.push({ kind: 'hint', text: hint, tone: 'subtle' })
  return { state, headline, tone, items } satisfies Diagnosis
}

/**
 * 只剩「改动被用户撤光了、等人定要不要重做」：和父计划那一步、点「合并」的提示说同一件事，不说「还没合回」。
 * 用户撤光以后自己又在分支里改了、提交了的不算：说成都没了，他会把分支连自己的提交一起删掉。已经收起的也不用再定
 */
function undoneOnly(task: DiagTask) {
  const b = task.branch
  const mine = !!b && !b.unreadable && !b.merged && !b.emptied
  return !mine && !taskGone(task) && !openWork(task).length && !diagnosisLeft(task) && !!needsRedo(task)
}

function headlineOf(
  task: DiagTask,
  state: ConvState,
  { word, report }: StateWord,
): { headline: string; tone: DiagTone } {
  // 执行中、等结果、等你处理的开头是和标题栏、侧栏、输入框占位同一个短词（shared/tasks/word.ts，分析稿 A8、U2）：
  // 以前这里写「这一轮说完了，在等结果推回来」，标题栏写「子对话等你处理」，同一件事两种说法
  switch (state) {
    case 'running': {
      const doing = report ? '' : childActivityText(childActivity(task))
      return { headline: doing ? t('{word}：{doing}', { word, doing }) : word, tone: report ? 'warning' : 'accent' }
    }
    case 'waiting':
      return { headline: word, tone: 'accent' }
    case 'needs':
      return { headline: word, tone: 'warning' }
    case 'failed': {
      const why = lastFailureNote(task.messages)
      return { headline: why ? t('这一轮失败了：{why}', { why }) : t('这一轮失败了'), tone: 'danger' }
    }
    case 'stopped':
      return { headline: t('已中断：{why}', { why: stopReasonText(task.stopReason) }), tone: 'subtle' }
    case 'wrapup':
      return { headline: t('只剩合回，在等父对话收尾'), tone: 'success' }
    case 'unfinished': {
      // 停在「先问用户」：等的是用户定，说「计划还没做完」看不出要自己拿主意
      if (askFirst(task)) return { headline: t('你结束了一次运行，在等你决定接下来怎么办'), tone: 'warning' }
      if (undoneOnly(task)) return { headline: t('改动都撤掉了，还没重做'), tone: 'warning' }
      const owed = !openWork(task).length && !diagnosisLeft(task) && unacceptedFiles(task)
      if (owed) return { headline: unacceptedText(task, 'user'), tone: 'warning' }
      if (openPlan(task)) return { headline: t('这一轮结束了，但计划还没做完'), tone: 'warning' }
      // 查 Bug 停在半路的：分支上多半什么都没改，说「改动还没合回」会让人去催它合回
      if (diagnosisLeft(task)) return { headline: t('这一轮结束了，诊断流程还没走完'), tone: 'warning' }
      const left = task.branch?.unreadable ? t('这一轮结束了，没查到改动合没合回') : t('这一轮结束了，改动还没合回')
      return { headline: left, tone: 'warning' }
    }
    default:
      if (task.resolved && task.child?.droppedAt)
        return { headline: t('已解决：改动都撤掉了，没有交付'), tone: 'success' }
      if (task.resolved) return { headline: t('已完成'), tone: 'success' }
      // 没提交过就撤光的，分支和原分支一样，状态是答完了：也写清改动没了
      if (undoneOnly(task)) return { headline: t('改动都撤掉了，还没重做'), tone: 'warning' }
      return task.cliAlive && task.awaitingUser
        ? { headline: t('这一轮答完了，在等你的下一句'), tone: 'success' }
        : { headline: t('这一轮答完了'), tone: 'success' }
  }
}

function hintOf(task: DiagTask, state: ConvState): string {
  if (state === 'stopped' || state === 'failed') return t('发消息或点「继续执行」接着做')
  if (state === 'unfinished' && askFirst(task)) return t('发消息告诉它接着做还是不做，它不会自己往下推')
  if ((state === 'unfinished' || (state === 'done' && !task.resolved)) && undoneOnly(task))
    return t('要重做就在这里发消息告诉它；不做了就去父对话右栏点「解决」')
  if (state === 'unfinished' && !task.parentTaskId) return t('发消息告诉它下一步，或者让它接着做计划')
  if (state === 'unfinished' && unacceptedFiles(task)) return t('让它请验收，或去父对话右栏点「解决」')
  if (state === 'unfinished') return t('父对话会收到状态；也可以直接在这里发消息让它接着做')
  return ''
}
