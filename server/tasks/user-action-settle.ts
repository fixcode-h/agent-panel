/**
 * 记下用户怎么结束等待（等你操作的收口）：单独一个文件，路由（user-actions.ts）和到达判断（user-arrival.ts）都用它
 */
import { settleWait } from '../../shared/plan/index.ts'
import type { Task } from '../../shared/schema.ts'
import { settleAction, type ActionSettle } from '../../shared/user-action.ts'
import { taskLog } from './log.ts'

/**
 * 记下用户怎么结束等待，计划里等它的那一步跟着收口；返回推给 Agent 的那一句（不翻译）。
 * 做不了算等的结果没成功：那一步退回进行中、写明缺什么，由 Agent 换办法
 */
export function settleUserAction(
  tk: Task,
  actionId: string,
  how: ActionSettle,
  reply: { text?: string; files?: string[] } = {},
) {
  const r = settleAction(tk, actionId, how, reply)
  if (!r.ok) return r
  settleWait(tk, 'user', actionId, how !== 'cannot')
  tk.updatedAt = new Date().toISOString()
  taskLog(tk.id, '等你操作结束', { action: actionId, how })
  return r
}
