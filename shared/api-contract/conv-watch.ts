/**
 * 对话之间的等待的接口契约（ADR 0099，写法见 ./define.ts）：等待条上的「已经好了，继续」「不等了」「取消」
 */
import { z } from 'zod'
import { Task } from '../schema.ts'
import { endpoint } from './define.ts'

export const convWaitContract = {
  settle: endpoint({
    method: 'POST',
    path: '/tasks/:id/watch/:wid',
    /** force：用户说已经好了（叫醒它接着做）；skip：不等了按现在的情况接着做；cancel：撤掉，不叫醒 */
    body: z.object({ do: z.enum(['force', 'skip', 'cancel']) }),
    res: Task,
  }),
}
