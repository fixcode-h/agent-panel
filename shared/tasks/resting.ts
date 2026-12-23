/**
 * 对话停在等下一句：这一轮已经答完、或者刚预热好，CLI 进程留着接用户下一句话（status 还是 running）。
 * 没有在执行，撤销改动、撤回、分叉、压缩、审查都能做：要改动会话的由服务端先关掉这个进程（server/tasks/keepalive.ts 的 closeWaiting）。
 * 停下等子任务的、派出的步骤还在跑的不算：这一轮还没做完，关了进程子任务也跟着没了，它们还在写文件，这时撤会抢着写同一批
 */
import type { Task } from '../schema.ts'

type Facts = Pick<Task, 'status'> &
  Partial<Pick<Task, 'working' | 'awaitingUser' | 'prewarming'>> & { steps?: readonly { status: string }[] }

const stepRunning = (x: Facts) => !!x.steps?.some((s) => s.status === 'running')

export const restingTask = (x: Facts) =>
  x.status === 'running' && !x.working && (!!x.awaitingUser || !!x.prewarming) && !stepRunning(x)

/** 真的在执行（含停下等子任务、派出的步骤还在跑）：撤销、撤回、分叉、压缩、审查要等它停下 */
export const taskInTurn = (x: Facts) => (x.status === 'running' && !restingTask(x)) || stepRunning(x)
