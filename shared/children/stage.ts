/**
 * 子对话走到哪一步的一两行（报告 B6）：诊断第几版、哪几样用户已经确认、是不是在等用户、评审和测试走到哪、收没收尾。
 * 父对话写信、向用户发问、列子对话时由面板附上（server/tasks/children/stage-news.ts），写给子对话的信末尾也带一句。
 * 起因：用户在子对话的弹窗里确认了方案和修复，父对话不知道，还在问用户「要不要先交诊断报告」。
 * 全从现有状态算，不另存一份；给 Agent 看的提示词，不翻译。计划做到第几步不放进来：每步都变，会变成每次都重复
 */
import type { Agent, Task } from '../schema.ts'
import { causeAgreed, fixApproved, noFixOf, PHASE_TEXT, phaseOf, planApproved, verOf } from '../bug/phase.ts'
import { STAGE_TEXT } from '../design-child/index.ts'
import { needsFix } from '../plan/index.ts'
import { reviewerCheck, reviewSteps } from '../review/reviewer.ts'
import { verdictOf } from '../submitted.ts'
import { inLang } from '../i18n.ts'
import { unacceptedFiles, unacceptedText } from './unaccepted.ts'

export type StageTask = Pick<
  Task,
  'bug' | 'child' | 'requests' | 'steps' | 'plans' | 'testRuns' | 'mergedAt' | 'parentTaskId'
> &
  Partial<Pick<Task, 'resolved' | 'worktree'>>

export interface ChildStage {
  /** 整句；什么都还没有（刚开始、只做普通改动）时是空串 */
  text: string
  /** 只含用户拍板的那部分：它变了，父对话手上的选项、条件句就可能过时 */
  decided: string
}

/** 诊断报告走到哪：第几版、这一版用户点没点、根因 / 方案 / 修复各自确认了没有 */
function bugLine(tk: Pick<Task, 'bug'>): string {
  // 直接修的（kind: fix）不走诊断流程，没有报告要确认
  if (tk.bug?.kind !== 'report') return ''
  const list = tk.bug.diagnoses ?? []
  const d = list.at(-1)
  if (!d) return '还没交过诊断报告'
  const phase = phaseOf(d)
  const at = `诊断第 ${verOf(d, list)} 版（${PHASE_TEXT[phase]}）`
  if (d.status === 'cancelled') return `${at}用户点了「不修了」`
  const now =
    d.status === 'pending'
      ? d.awaiting
        ? '在等用户复现、贴日志'
        : '在等用户确认'
      : d.status === 'approved'
        ? // 根因、方案、修复确认了没有下面统一列，这里只说另外两种
          phase === 'evidence'
          ? '用户同意加日志'
          : phase === 'verify'
            ? '用户确认验证通过'
            : ''
        : d.status === 'answered'
          ? '用户给了日志，在分析'
          : d.status === 'questioned'
            ? d.intent === 'reject'
              ? '用户不认同，在改'
              : '用户提了问题，在改'
            : '已被新的一版取代'
  // 方案确认了，根因就是跟着定的（快速级别合成一版，档案里没有单独确认过根因）
  const plan = planApproved(list)
  const gates: [string, boolean][] = [
    ['根因', plan || causeAgreed(list)],
    // 结论是不用改代码：后面没有方案和修复要确认
    ...(noFixOf(d) && d.status === 'approved'
      ? []
      : ([
          ['修复方案', plan],
          ['修复', fixApproved(list)],
        ] as [string, boolean][])),
  ]
  const yes = gates.filter((g) => g[1]).map((g) => g[0])
  const no = gates.filter((g) => !g[1]).map((g) => g[0])
  const gone = [yes.length && `用户已确认${yes.join('、')}`, no.length && `还没确认${no.join('、')}`].filter(Boolean)
  return `${at}${now}${gone.length ? `${now ? '；' : '：'}${gone.join('，')}` : ''}`
}

/** 方案子对话（ADR 0095）：方案、文档定稿各交到第几版、用户点没点 */
function designLine(tk: Pick<Task, 'child'>): string {
  const d = tk.child?.design
  if (!d) return ''
  if (d.stage === 'write') return '方案和文档定稿用户都已确认，在写文档'
  const list = d.stage === 'plan' ? d.plan : d.draft
  const before = d.stage === 'draft' ? '方案用户已确认，' : ''
  const last = list.at(-1)
  if (!last) return `${before}还没交过${STAGE_TEXT[d.stage]}`
  return `${before}${STAGE_TEXT[d.stage]}第 ${list.length} 版${last.result ? '用户提了意见，在改' : '在等用户确认'}`
}

function reviewLine(tk: Pick<Task, 'steps' | 'plans'>, agents: Pick<Agent, 'id' | 'name' | 'origin'>[]): string {
  const last = reviewSteps(tk.steps, reviewerCheck(agents)).at(-1)
  const planned = (tk.plans?.at(-1)?.steps ?? []).filter((s) => s.review)
  if (!last) return planned.length ? '评审还没做' : ''
  if (last.status === 'running' || last.status === 'pending') return '评审进行中'
  const verdict = verdictOf(last)
  if (last.status !== 'done' || !verdict) return '评审没跑完'
  // 收尾门禁查出评审之后又改了文件，把这一步退回来了（shared/plan/review.ts）
  if (planned.some(needsFix)) return '评审之后又改了文件，要接着看这部分'
  if (planned.some((s) => s.status !== 'done')) return '评审给了结论，在处理意见'
  return '评审做完'
}

const testLine = (tk: Pick<Task, 'testRuns'>) => {
  const bad = tk.testRuns.filter((r) => !r.ok)
  if (bad.length) return `测试没通过：${bad.map((r) => r.stepName || r.stepId || '未命名').join('、')}`
  return tk.testRuns.length ? '测试通过' : ''
}

const WRAP_TEXT = {
  requested: '已请父对话收尾，等 finish_child',
  merging: '父对话在合并它的分支',
  failed: '上次合回没成',
  testing: '已合回，父对话在跑合并后的测试',
  'test-failed': '已合回，合并后的测试没通过，在修',
} as const

export function childStage(tk: StageTask, agents: Pick<Agent, 'id' | 'name' | 'origin'>[]): ChildStage {
  const asks = (tk.child?.parentAsks?.length ?? 0) + tk.requests.length
  const decided = [bugLine(tk), designLine(tk)].filter(Boolean).join('；')
  const wrap = tk.child?.wrapRequest
  const left = unacceptedFiles(tk) ? inLang('zh', () => unacceptedText(tk, 'user')) : ''
  const text = [
    decided,
    asks ? `有 ${asks} 个提问或确认在等回答` : '',
    reviewLine(tk, agents),
    testLine(tk),
    wrap ? WRAP_TEXT[wrap.state] : left || (tk.mergedAt ? '已合回父对话的分支' : ''),
  ]
    .filter(Boolean)
    .join('；')
  return { text, decided }
}

/** 写给子对话的信末尾那一句：信里的条件句（「方案确认了就…」）可能是照旧状态写的，以这句为准 */
export const letterStage = (text: string) => `（面板附：你现在的阶段是：${text}。信里按别的阶段写的话以这一句为准。）`

/** 父对话还不知道的变化，一个子对话一行 */
export const stageRows = (rows: { id: string; title: string; text: string }[]) =>
  rows.map((r) => `- 「${r.title}」（id ${r.id}）：${r.text}`).join('\n')
