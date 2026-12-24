/**
 * 现在各次调用实际在用「谁家的哪个模型」（设计稿 4 期）：
 * - 到全局花费上限时，要停的是走供应商的那几个（用账号的不停）：server/usage/cap.ts 从 liveRunsVia 取；
 * - 一轮失败后换备用供应商，要知道是哪一家出的问题：server/tasks/quota-resume.ts 从 lastRunAt 取。失败后再按对话的选择算一遍不行：
 *   执行中用户可能已经换了模型、改了三档，算出来的不是刚才出错的那家。
 * 都是 resolveTarget（run-setup.ts）定下来那一刻登记，自动重跑换了家也跟着换
 */
import { taskMap } from '../runtime/task-state.ts'

export interface RunAt {
  taskId: string
  /** 节点、子任务的 id；对话自己是空串 */
  step: string
  /** 谁家的哪个模型（shared/settings.ts 的 runKeyOf） */
  key: string
  cli: string
  model: string
  /** 供应商 id；用账号跑的是空串 */
  api: string
}

const live = new Set<RunAt>() // 模块状态：会话，跟着进程一起没
/** 对话 id → 节点 id → 最近一次。只在内存里：用它的时候就是刚失败那一刻，重启后没有也不影响 */
const last = taskMap<Map<string, RunAt>>('run-key.last')

/** 登记一次调用，返回注销函数（进程收掉时调） */
export function noteRunAt(r: RunAt): () => void {
  live.add(r)
  const steps = last.get(r.taskId) ?? new Map<string, RunAt>()
  last.set(r.taskId, steps.set(r.step, r))
  return () => void live.delete(r)
}

/**
 * 正在跑的里面走供应商的。停在等下一句的也在里面：不收掉的话，用户的下一句直接交给那个进程，绕过了开跑前的花费检查
 */
export const liveRunsVia = (): RunAt[] => [...live].filter((r) => r.api)

/** 这个对话（step 省略）或它的某个节点、子任务最近一次用的谁；没跑过是 undefined */
export const lastRunAt = (taskId: string, step = ''): RunAt | undefined => last.get(taskId)?.get(step)

/**
 * 一次调用（连同它的自动重跑）占的登记：重跑时可能已经换了家，后一次顶掉前一次；调用收完时一起注销。
 * 放在 RetryState 里一路传下去，中间哪一步抛错都由最外面的 runWithSlot 收
 */
export function runSeat() {
  let off: (() => void) | undefined
  return {
    take(r: RunAt) {
      off?.()
      off = noteRunAt(r)
    },
    free() {
      off?.()
      off = undefined
    },
  }
}
export type RunSeat = ReturnType<typeof runSeat>
