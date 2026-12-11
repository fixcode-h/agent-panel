/**
 * 在工具里等结果的调用（等后台命令、编译，ADR 0103）遇到要这个对话先处理的消息时提前返回。
 * 消息进正在跑的对话只有 steerTask 一个入口（用户插话、父子对话的话、队友传话），它在交出消息时调 interruptWaits；
 * 等待的一方（server/pending/waits.ts，在 server/tasks/jobs.ts 里建）登记在这里，两边不直接互相 import
 */
const subs = new Set<(taskId: string) => void>() // 模块状态：会话，跟着进程或连接一起没

/** 登记：有消息要某个对话先处理时调 fn；返回撤销 */
export function onWaitInterrupt(fn: (taskId: string) => void) {
  subs.add(fn)
  return () => subs.delete(fn)
}

/** 这个对话来了要先处理的消息：让它名下在等的工具提前返回 */
export function interruptWaits(taskId: string) {
  for (const fn of subs) fn(taskId)
}
