import type { Agent, Task } from '../../../../shared/schema.ts'
import type { RealContext } from '../../../exec/real-context.ts'
import { t } from '../../../../shared/i18n.ts'
import { reviewAskPrompt, type ReviewScope, type ReviewWay } from '../../../../shared/review/ask.ts'
import { gitNumstat } from '../../../exec/git.ts'
import { saidTarget } from '../../../exec/review-slash.ts'
import { compareBase } from '../../../exec/review-base.ts'

/** 像分支名、标签或提交号的（HEAD~1、feature/login、v1.2）：找不到就说找不到，别的当成一句要求。空的也算 */
const BRANCH_LIKE = /^[\w./@^~#+-]*$/

/** 这一轮怎么发：text 是对话里显示的那句；prompt 是交给 Agent 的（派评审），op 是让 CLI 自己审一轮 */
type ReviewPlan = { text: string; prompt?: string; op?: RealContext['op'] } | { error: string }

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
    if (!open) return { error: t('项目不是 git 仓库，没法审查改动') }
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
  const scope: ReviewScope | undefined = said
    ? { kind: 'said', text: said }
    : branch
      ? { kind: 'branch', branch }
      : task.changes.length
        ? { kind: 'own' }
        : open && Object.keys(open).length
          ? { kind: 'uncommitted' }
          : undefined
  if (!scope)
    return {
      error: open
        ? t('没有可审查的改动：这个对话没改过文件，工作区里也没有还没提交的。要看已经提交的，发「/review 分支名」')
        : t('没有可审查的改动：这个对话自己没改过文件。子对话改的，进那个子对话里点「审查改动」'),
    }
  const coordinator = !task.parentTaskId && !!agents.find((a) => a.id === task.agentId)?.canDelegate
  const text = said
    ? `/review ${said}`
    : scope.kind === 'own'
      ? t('审查这个对话改过的文件')
      : scope.kind === 'branch'
        ? byBranch()
        : t('审查还没提交的改动')
  return { text, prompt: reviewAskPrompt(task, agents, scope, coordinator) }
}
