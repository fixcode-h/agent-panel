import type { Task } from '../../shared/schema.ts'
import { wrapUpPending } from '../../shared/task.ts'
import { HEARD_TEXT, justHeard } from '../../shared/plan/ask-first.ts'
import { heardWrapAsk, wrapWaitingBlock, wrapWaitingNudge } from '../../shared/prompt/letters/wrap.ts'
import { awaitFacts, awaiting, type AwaitFacts, type AwaitKind, type AwaitPoint } from '../../shared/tasks/awaiting.ts'
import { awaitedJob } from '../background.ts'
import { hasHeld } from '../exec/delivery.ts'
import type { TasksScope } from './scope.ts'
import { freshTask } from './read.ts'

/**
 * 「现在在等什么」的事实收集（判断在 shared/tasks/awaiting.ts）。结束前钩子、一轮结束后的提醒、催子对话收尾
 * 都从这里取，不在各自文件里再拼一张条件表。写成只要用到的几个成员的普通函数，测试里的假 scope 不用跟着加成员
 */
type Waits = Pick<TasksScope, 'startQueue' | 'background'>

/** 名下在跑的子对话、工作流运行各几个（children/count.ts 的 childCountsOf） */
export type KidsBusy = (id: string) => Promise<{ working: number; runs: number }>

/** 这个对话现在每种等待有没有 */
export async function awaitFactsOf(sc: Waits, tk: Task, kidsBusy: KidsBusy): Promise<AwaitFacts> {
  const kids = await kidsBusy(tk.id)
  return awaitFacts(tk, {
    input: hasHeld(tk.id) || sc.startQueue.has(tk.id),
    background: sc.background.list(tk.id).filter(awaitedJob).length,
    children: kids.working + kids.runs,
  })
}

/** 写进日志的说法：排着的消息、收尾请求沿用原来的名字，状态诊断和以前的导出能对上 */
export function awaitWhy(tk: Pick<Task, 'child'>, kind: AwaitKind | ''): string {
  if (kind === 'input') return 'input-queued'
  if (kind === 'wrap') return `wrap:${tk.child?.wrapRequest?.state ?? ''}`
  return kind
}

/** 在这个判断点上在等什么（日志里的说法）；没在等返回空 */
export async function awaitingAt(sc: Waits, tk: Task, point: AwaitPoint, kidsBusy: KidsBusy): Promise<string> {
  return awaitWhy(tk, awaiting(await awaitFactsOf(sc, tk, kidsBusy), point))
}

/**
 * 名下请过收尾、父对话还没处理的子对话（只有项目里的顶层对话能 finish_child）。
 * 正在合并的、父对话已经交回了话（排着等它开新一轮）的不算没处理
 */
export async function wrapWaiting(
  sc: Pick<TasksScope, 'live' | 'store' | 'merging' | 'startQueue'>,
  tk: Task,
): Promise<Task[]> {
  if (tk.parentTaskId || !tk.projectId) return []
  const kids = (await sc.store.list()).filter((k) => k.parentTaskId === tk.id).map((k) => freshTask(sc, k))
  return wrapUpPending(kids).filter((k) => !sc.merging.has(k.id) && !hasHeld(k.id) && !sc.startQueue.has(k.id))
}

/** 这几个收尾请求的键：钩子和一轮结束后的提醒按同一个键记次数、认是不是同一件事 */
const wrapKey = (kids: Task[]) => `wrap:${kids.map((k) => `${k.id}@${k.child?.wrapRequest!.at}`).join(',')}`

/**
 * 催父对话收这几个子对话：按什么记次数、对它说什么，钩子（block）和一轮结束后的提醒（nudge）共用。
 * once：用户刚在「先问用户」上回了话、Agent 还没照着动计划。他可能只问了一句，催它合回来等于替他同意；
 * 完全不催，他说了「合回来」、Agent 只应一声就停的，两边又互相等住。所以按这句话只问一次（和 shared/drive.ts 的 planAsk 一样）
 */
export function wrapAsk(tk: Task, kids: Task[]) {
  const list = kids.map((k) => ({ id: k.id, title: k.title, branch: k.worktree?.state === 'active' }))
  const heard = justHeard(tk)
  if (!heard) return { key: wrapKey(kids), once: false, block: wrapWaitingBlock(list), nudge: wrapWaitingNudge(list) }
  const text = heardWrapAsk(list, HEARD_TEXT)
  return { key: `${wrapKey(kids)}|heard:${heard}`, once: true, block: text, nudge: text }
}
