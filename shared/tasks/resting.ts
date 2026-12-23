/**
 * 对话停在等下一句：这一轮已经答完、或者刚预热好，CLI 进程留着接用户下一句话（status 还是 running）。
 * 没有在执行，撤回、分叉、压缩、审查都能做：要改动会话的由服务端先关掉这个进程（server/tasks/keepalive.ts 的 closeWaiting）。
 * 停下等子任务的不算（那时 awaitingUser 是 false）：这一轮还没做完，关了进程子任务也跟着没了
 */
import type { Task } from '../schema.ts'

type Facts = Pick<Task, 'status'> & Partial<Pick<Task, 'working' | 'awaitingUser' | 'prewarming'>>

export const restingTask = (x: Facts) => x.status === 'running' && !x.working && (!!x.awaitingUser || !!x.prewarming)

/** 真的在执行（含停下等子任务）：撤回、分叉、压缩、审查要等它停下 */
export const taskInTurn = (x: Facts) => x.status === 'running' && !restingTask(x)
