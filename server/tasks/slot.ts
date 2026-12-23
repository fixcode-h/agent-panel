import type { Task } from '../../shared/schema.ts'
import { releaseIfSame, reserveOnce } from '../slots.ts'
import type { createTaskStore } from './store.ts'
import type { Live } from './types.ts'

/**
 * 执行位：占住、让出，以及没开起来时把任务还原。
 *
 * 执行位上的任务和存储里的是同一个对象（见 held.ts），不再各拿一份拷贝：执行中别处取这个对话改了名、
 * 挂了独立分支，这一轮落盘时不会用旧的盖回去，反过来也一样。代价是「占住以后改了几个字段、没开起来就让出」
 * 不会再随着拷贝一起丢掉，改过什么要自己还原（keepRunState、keepTurn）。
 */
export function createSlots(live: Map<string, Live>, store: Pick<ReturnType<typeof createTaskStore>, 'own'>) {
  return {
    /**
     * 同步占住任务的执行位：检查和占住是同一步，避免两次请求在 await 的间隙里各自启动一遍。
     * 已经在执行时返回已有的那一份（fresh 为 false），由调用方决定复用还是返回 409，不能覆盖
     */
    reserve: (task: Task) =>
      reserveOnce(live, task.id, (): Live => {
        // 面板放弃这份执行时（进程没了、停不下来，见 keepalive.ts 的 abandonLive）让 done 也跟着结束
        let abandon = () => {}
        const abandoned = new Promise<void>((r) => (abandon = r))
        return { task: store.own(task), stop: false, abort: new AbortController(), rev: 0, abandon, abandoned }
      }),
    /** 只释放自己的执行位：旧的一轮收尾时不能把新的一轮删掉 */
    release: (entry: Live) => releaseIfSame(live, entry.task.id, entry),
  }
}

/** 开始一轮要标的「执行中」（run.ts 的 start 开头）先记下原样，没开起来时还原：不然没有进程在跑却一直显示执行中 */
export function keepRunState(task: Task): () => void {
  const { status, working, awaitingUser, prewarming, runStartedAt, quotaResume } = task
  const usage = task.usage.agents[task.agentId]
  const speed = usage && { tps: usage.tps, lastTps: usage.lastTps }
  return () => {
    Object.assign(task, { status, working, awaitingUser, prewarming, runStartedAt, quotaResume })
    if (usage) Object.assign(usage, speed)
  }
}

/**
 * 接着说、继续执行之前先记下对话记录和几个字段，这一轮没开起来时还原：上一轮留下的「已中断」说明放回去，
 * 自己加的那几条（own）拿掉；等的时候别处记进来的消息留着。
 */
export function keepTurn(task: Task, keys: (keyof Task)[]) {
  const fields = Object.fromEntries(keys.map((k) => [k, task[k]]))
  const messages = [...task.messages]
  return (own: string[] = []) => {
    const had = new Set(messages)
    task.messages = [...messages, ...task.messages.filter((m) => !had.has(m) && !own.includes(m.id))]
    Object.assign(task, fields)
  }
}
