import type { BuildOptions } from '../../shared/clis.ts'
import type { Orchestra } from '../../shared/engine/host.ts'
import { reviewAskPrompt, reviewWay } from '../../shared/review/ask.ts'
import type { RealContext } from './real-context.ts'

/**
 * 审查、压缩这类操作交给 CLI 的提示词（CLI 自己没有对应模式时用）。从 runner.ts 挪出来：runner 只管调度
 */

/** 审查改动时给不支持审查模式的 CLI 的要求 */
export function reviewPrompt(target: Extract<NonNullable<BuildOptions['op']>, { kind: 'review' }>['target']) {
  const what =
    target.type === 'base'
      ? `当前分支相对 ${target.branch} 的改动（git diff ${target.branch}...HEAD）`
      : target.type === 'custom'
        ? target.instructions
        : '工作区里还没提交的改动（git diff HEAD，包括新建的文件）'
  return [
    `请审查${what}。`,
    '只审查，不要修改任何文件。',
    '按严重程度从高到低列出发现的问题，编号 R1、R2…（用户要按编号说哪几条改）：每条写明文件和行号、问题是什么、为什么是问题、建议怎么改。',
    '重点看会导致错误行为的问题（逻辑错误、边界情况、并发、安全、资源泄漏），其次是可维护性；不要列纯粹的格式问题。',
    '没有发现问题就直接说没有问题。',
  ].join('\n')
}

/** 用户在 /review 后面写的是一句话，不是分支名：让 CLI 自己审时照原话交给它 */
export const saidTarget = (text: string) => ({
  type: 'custom' as const,
  instructions: `改动。用户写的范围和要求：「${text}」（没说范围就看还没提交的改动）`,
})

/**
 * 当普通消息发出去的「/review …」（后面写了一句话、从别处发来的）展开成什么；页面上的 /review 和按钮走 POST /tasks/:id/review。
 * 返回 undefined 用通用的那份：全能对话按用户分配开评审子对话（shared/commands.ts）
 */
function reviewSlash(
  args: string,
  { task, agents, settings }: Pick<RealContext, 'task' | 'agents' | 'settings'>,
  orch?: Pick<Orchestra, 'coordinator'>,
): string | undefined {
  const way = reviewWay(task, agents, settings)
  if (way === 'child') return undefined
  if (way === 'cli' || !orch) return reviewPrompt(args ? saidTarget(args) : { type: 'uncommitted' })
  const scope = args
    ? { kind: 'said' as const, text: args }
    : { kind: task.changes.length ? ('own' as const) : ('uncommitted' as const) }
  return reviewAskPrompt(task, agents, scope, !!orch.coordinator)
}

/** 按对话不同写法不一样的内置命令（见 server/slash.ts 的 BuiltinOf）：新开一轮和留着的进程收到下一句都用它 */
export const panelSlash =
  (ctx: Parameters<typeof reviewSlash>[1], orch?: Pick<Orchestra, 'coordinator'>) => (name: string, args: string) =>
    name === 'review' ? reviewSlash(args, ctx, orch) : undefined

/** Command Code 不能压缩会话：请它把对话整理成摘要，下一轮开新会话时带上 */
export const SUMMARY_PROMPT =
  '请把我们到目前为止的对话整理成一份摘要，用于在新的会话里继续工作：包括要做的事、已经做了什么（改了哪些文件、关键的决定和原因）、' +
  '还没做完的、需要注意的问题。只输出摘要本身，不要做别的事，也不要修改文件。'
