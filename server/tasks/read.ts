/**
 * 读任务的唯一入口（复查报告 A1）：正在运行的对话内存里有一份（就地改），盘上还有一份。
 * 各处以前手写「live.get(id)?.task ?? store.get(id)」，绕过了 idle() 的纠正，
 * 会把一个早就没进程的对话当成「执行中」。按 id 取用 currentTask，手里已有一份（列表、快照）用 freshTask（只读显示的再套 idleTask）。
 * 写成只要 live、store 的普通函数，测试里的假 scope 不用跟着加成员。
 */
import type { Task } from '../../shared/schema.ts'
import { currentOf } from './held.ts'
import type { TasksScope } from './scope.ts'

type Reads = Pick<TasksScope, 'live' | 'store'>

/**
 * 落盘里还写着「执行中」、内存里却没有这个任务：进程早就不在了（面板重启过、崩溃过）。
 * 按已停止返回，否则页面会一直显示执行中，也不会把 CLI 重新启动回来。
 */
export const idleTask = (sc: Pick<TasksScope, 'live'>, task: Task): Task =>
  task.status === 'running' && !sc.live.has(task.id)
    ? {
        ...task,
        status: 'stopped' as const,
        stopReason: 'restart' as const,
        working: false,
        awaitingUser: false,
        prewarming: false,
      }
    : task

/**
 * 手里的一份任务（列表、快照、调用方传进来的）换成内存里那份：在跑的以内存为准；没在跑、手里那份是被放弃的那一轮的，
 * 换成现在的那份（写作废的那份会被忽略）。列表里取的那份只在取出来的当下算数，等过别的事要写回的用 readTask 再取。
 * 不做 idle 纠正：调用方常常接着就地改它再落盘，纠正会换成一份拷贝，改动就丢了；只读显示的再套一层 idleTask
 */
export const freshTask = (sc: Pick<TasksScope, 'live'>, task: Task): Task =>
  sc.live.get(task.id)?.task ?? currentOf(task)

/**
 * 按 id 取要就地改的那一份：在跑的取内存那份，其余取盘上那份（store 缓存里的同一个对象），不做 idle 纠正。
 * 改完照常落盘；纠正会换成拷贝，别处再读缓存就看不到这次改动。
 * 只读来判断、显示的用 currentTask。等 working、awaitingUser 这些运行时字段搬出任务记录（复查报告 A1 第 3 步），
 * idle 只剩改 status 一件事，两者再合成一个。
 */
export async function readTask(sc: Reads, id: string): Promise<Task | null> {
  return sc.live.get(id)?.task ?? (await sc.store.get(id))
}

/** 按 id 取任务（含完整对话）来判断、显示：在跑的取内存那份，其余读盘并纠正盘上残留的「执行中」 */
export async function currentTask(sc: Reads, id: string): Promise<Task | null> {
  const entry = sc.live.get(id)
  if (entry) return entry.task
  const task = await sc.store.get(id)
  return task ? idleTask(sc, task) : task
}

/**
 * 手里这份（task）看着是停的，其实已经又开工了：
 * - 执行位已经占住、还在启动：done 还没赋值，working 也还没标上，光看对话看不出来；
 * - 手里拿的是被放弃的那一份（store.detach 换过），新的一轮跑在另一份上。
 * 平常同一个对话只有一份，新一轮跑起来后手里这份的 working 就是真的，由调用方自己看。
 * 一轮结束后的收口、上报要查 git、读盘，等这些回来时常常已经接着做了：照停着算，父对话会收到「已完成」「未完成」，
 * 独立目录还可能被当成交付完了删掉。这种时候都等新的一轮结束再说
 */
export function turnAgain(sc: Pick<TasksScope, 'live'>, task: Task): boolean {
  const e = sc.live.get(task.id)
  return !!e && (!e.done || (e.task !== task && !!e.task.working))
}

/**
 * 按 id 取任务本身（用量、节点、状态），不读完整对话：执行中的取内存里那份，其余读任务文件。
 * 每秒刷一次的用量统计用它：currentTask 会把 `.messages.jsonl` 读进 full 缓存，
 * 一个奔跑中的任务带几个子对话，每秒就把整棵树的消息全读一遍，还会把用户刚看过的任务挤出缓存。
 */
export async function metaTask(sc: Reads, id: string): Promise<Task | null> {
  const entry = sc.live.get(id)
  if (entry) return entry.task
  const task = await sc.store.getMeta(id)
  return task ? idleTask(sc, task) : task
}
