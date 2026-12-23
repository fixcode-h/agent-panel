import { existsSync } from 'node:fs'
import type { Agent, Task } from '../../../../shared/schema.ts'
import type { RealContext } from '../../../exec/real-context.ts'
import { t } from '../../../../shared/i18n.ts'
import { reviewAskPrompt, type ReviewScope, type ReviewWay } from '../../../../shared/review/ask.ts'
import { gitNumstat } from '../../../exec/git.ts'
import { saidTarget } from '../../../exec/review-slash.ts'
import { compareBase } from '../../../exec/review-base.ts'
import { ownFiles } from '../../../own-changes.ts'
import { keptEdits } from '../../../turn/keep/since.ts'

/** 像分支名、标签或提交号的（HEAD~1、feature/login、v1.2）：找不到就说找不到，别的当成一句要求。空的也算 */
const BRANCH_LIKE = /^[\w./@^~#+-]*$/

/** 这一轮怎么发：text 是对话里显示的那句；prompt 是交给 Agent 的（派评审），op 是让 CLI 自己审一轮 */
type ReviewPlan = { text: string; prompt?: string; op?: RealContext['op'] } | { error: string }

/**
 * 用户没说范围时审什么：这个对话自己改过的；它没改过文件就看还没提交的（open 是工作区里没提交的改动，不是 git 时为 null）。
 * 改完已经合回去、独立分支的目录回收了的：再开一轮时分支从合回去的那边重建、改动从头算，所以点名从它开始时的提交比；
 * 那个提交在这边找不到了（换了分支、历史改写过）返回 lost，比出来的不是它的改动，不能拿去评审
 */
async function defaultScope(dir: string, task: Task, open: Record<string, string> | null) {
  // 不是 git 的：清单只记 CLI 报的写文件，只用命令改过代码的看每轮记录和留底，不然会说「没改过文件」
  if (!open && dir && (ownFiles(task, dir).size || (await keptEdits(task, dir).catch(() => undefined))?.length))
    return { kind: 'own' as const }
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
  const byBranch = () => t('审查相对 {branch} 的改动', { branch })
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
      text: said ? `/review ${said}` : branch ? byBranch() : t('审查还没提交的改动'),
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
      ? t('审查这个对话改过的文件')
      : scope.kind === 'branch'
        ? byBranch()
        : t('审查还没提交的改动')
  return { text, prompt: reviewAskPrompt(task, agents, scope, coordinator) }
}
