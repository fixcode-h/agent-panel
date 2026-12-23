import { existsSync } from 'node:fs'
import type { Agent, Task } from '../../../../shared/schema.ts'
import type { RealContext } from '../../../exec/real-context.ts'
import type { TasksScope } from '../../scope.ts'
import { t } from '../../../../shared/i18n.ts'
import { builtinPrompt } from '../../../../shared/commands.ts'
import { reviewAskPrompt, reviewWay, type ReviewScope, type ReviewWay } from '../../../../shared/review/ask.ts'
import { gitNumstat } from '../../../exec/git.ts'
import { panelSlash, saidTarget } from '../../../exec/review-slash.ts'
import { compareBase } from '../../../exec/review-base.ts'
import { ownFiles } from '../../../own-changes.ts'
import { keptWhole } from '../../../turn/keep/since.ts'
import { detectVcs } from '../../../vcs/detect.ts'
import { getSettings } from '../../../settings.ts'

/** 像分支名、标签或提交号的（HEAD~1、feature/login、v1.2）：找不到就说找不到，别的当成一句要求。空的也算 */
const BRANCH_LIKE = /^[\w./@^~#+-]*$/

/** 这一轮怎么发：text 是对话里显示的那句；prompt 是交给 Agent 的（派评审），op 是让 CLI 自己审一轮 */
type ReviewPlan = { text: string; prompt?: string; op?: RealContext['op'] } | { error: string }

/** 对话里显示的那几句短的：planReview 写，reviewArg 认 */
const OWN = () => t('审查这个对话改过的文件')
const UNCOMMITTED = () => t('审查还没提交的改动')
const byBranch = (branch: string) => t('审查相对 {branch} 的改动', { branch })

/**
 * 不是 git 的项目：这个对话自己改过、现在还在的有没有。清单只记 CLI 报的写文件，只用命令改过代码的看留底，不然会说「没改过文件」。
 * 留底和磁盘上现在的比，撤回去了的不算：改文件的工具调用撤了也还留在消息里，照它算的话，都撤完了还会派一次没东西可看的评审。
 * 没有留底可比的（清掉了、分叉出来的）、一时读不出来的才只看消息
 */
async function ownLeft(task: Task, dir: string) {
  if (task.changes.length) return true
  const kept = await detectVcs(dir)
    .then(({ vcs }) => keptWhole(task, dir, vcs))
    .catch(() => undefined)
  return kept ? kept.length > 0 : ownFiles(task, dir).size > 0
}

/**
 * 用户没说范围时审什么：这个对话自己改过的；它没改过文件就看还没提交的（open 是工作区里没提交的改动，不是 git 时为 null）。
 * 改完已经合回去、独立分支的目录回收了的：再开一轮时分支从合回去的那边重建、改动从头算，所以点名从它开始时的提交比；
 * 那个提交在这边找不到了（换了分支、历史改写过）返回 lost，比出来的不是它的改动，不能拿去评审
 */
async function defaultScope(dir: string, task: Task, open: Record<string, string> | null) {
  if (!open && dir) return (await ownLeft(task, dir)) ? { kind: 'own' as const } : undefined
  if (!task.changes.length) return open && Object.keys(open).length ? { kind: 'uncommitted' as const } : undefined
  const wt = task.worktree
  if (!wt || wt.state === 'discarded' || existsSync(wt.path)) return { kind: 'own' as const }
  const base = await compareBase(dir, task.baseRef)
  if (!base || base !== task.baseRef) return 'lost'
  return { kind: 'merged' as const, base, files: task.changes.map((c) => c.path) }
}

/**
 * 「审查改动」这一轮审什么、怎么交给对话。没有可审的在这里就说清楚：
 * 以前没有改动、分支名写错也照样跑一轮，等半天才看到一句「没有问题」。
 */
export async function planReview(
  dir: string,
  task: Task,
  agents: Agent[],
  way: ReviewWay,
  arg = '',
): Promise<ReviewPlan> {
  // 全能对话（shared/parent-modes）：审查是用户分配的一个评审子对话（中档模型、只读），不在主对话里就地审查。
  // 按用户打的「/review」当普通消息发，展开成「用户分配」一节（shared/commands.ts），主对话据此开子对话
  if (way === 'child') return { text: `/review${arg ? ` ${arg}` : ''}` }
  /** 还没提交的改动；null 就是不是 git 仓库 */
  const open = dir ? await gitNumstat(dir, '') : null
  // /review 后面先当分支认（分支名也可以是中文）；没有这个分支、又不像分支名的是用户写的一句要求
  const found = !!arg && !!open && !!(await compareBase(dir, arg))
  const said = !found && !BRANCH_LIKE.test(arg) ? arg : ''
  const branch = said ? '' : arg
  if (branch && open && !found) return { error: t('找不到分支「{branch}」', { branch }) }
  if (way === 'cli') {
    // 不是 git 的（Chat 页、P4）没有「还没提交的」可说；用户写了要审什么的照写的审，当普通消息发、展开成让 CLI 审查的要求
    if (!open) return said ? { text: `/review ${said}` } : { error: t('项目不是 git 仓库，没法审查改动') }
    if (!arg && !Object.keys(open).length)
      return { error: t('没有可审查的改动：工作区里没有还没提交的。要看已经提交的，发「/review 分支名」') }
    const target = said
      ? saidTarget(said)
      : branch
        ? { type: 'base' as const, branch }
        : { type: 'uncommitted' as const }
    return {
      text: said ? `/review ${said}` : branch ? byBranch(branch) : UNCOMMITTED(),
      op: { kind: 'review', target },
    }
  }
  if (branch && !open) return { error: t('项目不是 git 仓库，没法和分支比；不写分支名就审查这个对话改过的文件') }
  const plain = branch ? { kind: 'branch' as const, branch } : await defaultScope(dir, task, open)
  if (plain === 'lost' && !said)
    return { error: t('这个对话改的已经合回去了，找不到它开始时的提交，看不出改了什么；发「/review 分支名」和分支比') }
  const rest = plain === 'lost' ? undefined : plain
  const scope: ReviewScope | undefined = said
    ? { kind: 'said', text: said, rest: rest ?? { kind: 'uncommitted' } }
    : rest
  if (!scope)
    return {
      error: open
        ? t('没有可审查的改动：这个对话没改过文件，工作区里也没有还没提交的。要看已经提交的，发「/review 分支名」')
        : t('没有可审查的改动：这个对话自己没改过文件。子对话改的，进那个子对话里点「审查改动」'),
    }
  const coordinator = !task.parentTaskId && !!agents.find((a) => a.id === task.agentId)?.canDelegate
  const text = said
    ? `/review ${said}`
    : scope.kind === 'own' || scope.kind === 'merged'
      ? OWN()
      : scope.kind === 'branch'
        ? byBranch(branch)
        : UNCOMMITTED()
  return { text, prompt: reviewAskPrompt(task, agents, scope, coordinator) }
}

/** 按对话现在的角色、设置、父对话定这一轮怎么审：点「审查改动」、发 /review 和重试时共用 */
export async function planTaskReview(s: TasksScope, task: Task, agents: Agent[], arg?: string): Promise<ReviewPlan> {
  const way = reviewWay(task, agents, await getSettings())
  // 子对话的提问先到父对话：父对话的「提问」关着就由它的 AI 答，到不了用户。这次是用户自己点的，要他来定，那就不用提问工具
  const parent = task.parentTaskId ? await s.store.get(task.parentTaskId) : undefined
  const asked = { ...task, askUser: task.askUser && (parent?.askUser ?? true) }
  // 目录查不出来（项目清单坏了……）照实报错，别当成「不是 git 仓库」
  return planReview(await s.taskDir(task), asked, agents, way, arg)
}

/** 对话里那句短的说的是审什么（/review 后面写的那段，没写是空串）；不是要求审查的返回 undefined */
export function reviewArg(text: string): string | undefined {
  if (text === OWN() || text === UNCOMMITTED()) return ''
  const said = /^\/review(?:\s+([\s\S]*))?$/.exec(text)
  if (said) return said[1]?.trim() ?? ''
  const [head, tail] = byBranch('\n').split('\n')
  const branch = text.slice(head.length, text.length - tail.length)
  return branch && text === byBranch(branch) ? branch : undefined
}

/**
 * 「审查改动」没交到 CLI 就出错了，再点「重试」时重新展开成完整的要求：
 * 对话里只有一句短的（完整的不存，免得以后每次带上之前的要求都带着它），照着它再算一份，和重新点一次一样。
 * text 不是要求审查的返回 undefined。现在算不出来（分支没了、合回去的那边重建过）不挡重试：
 * CLI 可能其实收到过、会话里有完整的，把原因一起交过去，没有的话由它告诉用户
 */
export async function reviewAgain(
  s: TasksScope,
  task: Task,
  agents: Agent[],
  text: string,
): Promise<{ prompt: string; op?: RealContext['op'] } | undefined> {
  const arg = reviewArg(text.trim())
  if (arg === undefined) return undefined
  const plan = await planTaskReview(s, task, agents, arg)
  if ('error' in plan)
    return {
      prompt: `${text}\n（面板没能重新展开这条审查要求：${plan.error}。会话里有完整的要求就照它做，没有就把原因告诉用户，不要自己换个范围审。）`,
    }
  if (plan.prompt || plan.op) return { prompt: plan.prompt ?? plan.text, op: plan.op }
  // 当普通消息发的 /review（全能对话开评审子对话、不是 git 的）：平时由交给 CLI 前的命令展开，重试时前面还有续接说明、认不出命令
  const ctx = { task, agents, settings: await getSettings() }
  return { prompt: panelSlash(ctx)('review', arg) ?? builtinPrompt('review', arg) }
}
