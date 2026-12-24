import { changeList } from '../../shared/conv-changes.ts'
import type { Orchestra } from '../../shared/engine/host.ts'
import { reviewAskPrompt, reviewWay } from '../../shared/review/ask.ts'
import { reviewPrompt } from './op-prompts.ts'
import type { RealContext } from './real-context.ts'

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
  const rest = { kind: changeList(task).length ? ('own' as const) : ('uncommitted' as const) }
  return reviewAskPrompt(task, agents, args ? { kind: 'said', text: args, rest } : rest, !!orch.coordinator)
}

/** 按对话不同写法不一样的内置命令（见 server/slash.ts 的 BuiltinOf）：新开一轮和留着的进程收到下一句都用它 */
export const panelSlash =
  (ctx: Parameters<typeof reviewSlash>[1], orch?: Pick<Orchestra, 'coordinator'>) => (name: string, args: string) =>
    name === 'review' ? reviewSlash(args, ctx, orch) : undefined
