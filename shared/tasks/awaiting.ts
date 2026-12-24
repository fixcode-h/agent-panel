/**
 * 「现在在等什么」：对话停下来时，有没有一样会自己推回来的东西。结束前钩子（server/tasks/before-end.ts）和
 * 一轮结束后的三条提醒（server/tasks/drive.ts）、催子对话收尾（server/tasks/children/turn-end.ts）都只问这里。
 *
 * 以前五处各写一张条件表，已经互相矛盾（2026-12-23 复查 V1-2）：只挂着常驻服务时钩子放行、轮后提醒却照推；
 * 登记了「等别的对话」没绑计划步骤时两层都拦，而登记工具的回话是「结束这一轮」。
 * 这里只看面板状态，不读回复文字；判断点之间故意不同的格子写在 IGNORED，每格写明原因
 */
import type { Task } from '../schema.ts'
import { activeWait } from '../conv-watch/index.ts'
import { askFirst } from '../plan/ask-first.ts'
import { runRunning, userWaiting } from '../task.ts'
import { helpersWorking } from './helpers.ts'

/**
 * 等待的种类（按判断的先后排）：
 * - asking：等用户回答、确认、动手；用户喊停了一次运行，计划停在「先问用户」（shared/plan/ask-first.ts）
 * - input：排着要接着处理的消息，或者正在启动
 * - background：后台命令的结果。常驻服务（BgJob.service）不算：它一直跑到被停掉，不会推结果回来
 * - helpers / workflow：派出去的子任务、自己的工作流运行
 * - wrap：自己已经请父对话收尾，在等父对话处理
 * - children：名下的子对话、名下的工作流运行
 * - conv：登记了「等别的对话」。不要求绑计划步骤：登记工具就是让它结束这一轮等着
 */
export const AWAIT_KINDS = ['asking', 'input', 'background', 'helpers', 'workflow', 'wrap', 'children', 'conv'] as const
export type AwaitKind = (typeof AWAIT_KINDS)[number]

/**
 * 判断点：
 * - plan：计划没做完要不要推（钩子 plan-open、nudgePlan）
 * - no-plan：没计划时要不要问一句做完没有（钩子 check-*、nudgeNoPlan）
 * - wrap-up：父对话要不要去收已经请了收尾的子对话（钩子 wrap-pending、nudgeWrapUp）
 * - merge：子对话要不要请父对话收尾（钩子 merge-owed、nudgeMerge）
 * - steer：执行中用户插的话还没转给子对话（只有钩子有这一档）
 */
export const AWAIT_POINTS = ['plan', 'no-plan', 'wrap-up', 'merge', 'steer'] as const
export type AwaitPoint = (typeof AWAIT_POINTS)[number]

/** 每种等待现在有没有：没列的种类就是没在等 */
export type AwaitFacts = Partial<Record<AwaitKind, boolean>>

/** 不算「在等」的格子和原因：其余种类在每个判断点都算。新加种类或判断点时先想清楚再往这里写 */
export const IGNORED: Partial<Record<AwaitPoint, Partial<Record<AwaitKind, string>>>> = {
  'wrap-up': {
    children: '别的子对话还在跑，不妨碍先收已经请了收尾的这几个；等全部跑完才提醒，先做完的就一直挂着',
    conv: '等的可能正是请了收尾的那个子对话：当成在等，两边会互相等住',
  },
  steer: {
    children: '用户插的话正是要转给在跑的子对话的，等它跑完再问就晚了',
  },
}

/** 任务记录以外的事实，由服务端给 */
export interface AwaitInput {
  /** 有排着要接着处理的消息，或者正在启动 */
  input: boolean
  /** 在等结果的后台命令条数（不含常驻服务，见 server/background.ts 的 awaitedJob） */
  background: number
  /** 名下在跑的子对话和工作流运行个数 */
  children: number
}

/** 从任务和服务端的事实算出每种等待 */
export function awaitFacts(
  tk: Pick<Task, 'requests' | 'status' | 'steps'> &
    Partial<Pick<Task, 'child' | 'bug' | 'userActions' | 'runs' | 'watch' | 'plans'>>,
  x: AwaitInput,
): AwaitFacts {
  const wrap = tk.child?.wrapRequest?.state
  return {
    asking: userWaiting(tk) || !!askFirst(tk),
    input: x.input,
    background: x.background > 0,
    helpers: helpersWorking(tk),
    workflow: runRunning(tk),
    wrap: wrap === 'requested' || wrap === 'merging' || wrap === 'testing',
    children: x.children > 0,
    conv: !!activeWait(tk),
  }
}

/** 在这个判断点上，它在等的第一样东西；没在等返回空 */
export function awaiting(facts: AwaitFacts, point: AwaitPoint): AwaitKind | '' {
  return AWAIT_KINDS.find((k) => facts[k] && !IGNORED[point]?.[k]) ?? ''
}
