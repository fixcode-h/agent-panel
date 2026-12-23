import type { createTaskStore } from './store.ts'
import type { Live } from './types.ts'

type Store = Pick<ReturnType<typeof createTaskStore>, 'update' | 'flushAll'>

/**
 * 面板要因为没接住的错误退出时：在跑的对话按内存里最新的样子写盘。
 * 流式输出时最多每 3 秒才存一次（run.ts 的 changed），只清合并窗口（flushAll）会丢掉这 3 秒说的话。
 * 已放弃的执行不写：它的停止状态早就落过盘，写回去会盖掉新的一轮
 */
export async function saveRunning(live: Iterable<Live>, store: Store) {
  const res = await Promise.allSettled(
    [...live]
      .filter((e) => e.task.working && !e.orphaned)
      .map((e) => store.update(e.task.id, e.task, { keepUpdatedAt: true, now: true })),
  )
  await store.flushAll()
  // 一个对话写不进去不耽误别的，但要让调用方记下来
  const bad = res.find((r) => r.status === 'rejected')
  if (bad) throw bad.reason
}
