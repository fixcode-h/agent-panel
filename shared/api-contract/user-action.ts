/**
 * 等你操作的接口契约（写法见 ./define.ts，规则见 shared/user-action.ts）
 */
import { z } from 'zod'
import { Task } from '../schema.ts'
import { endpoint, shaped } from './define.ts'
import { TaskShape } from './tasks.ts'

export const userActionContract = {
  /** 完成了（没有要交回的）/ 做不了（写原因）/ 跳过；交回内容走发消息 */
  settle: endpoint({
    method: 'POST',
    path: '/tasks/:id/user-action/:aid',
    body: z.object({ how: z.enum(['done', 'cannot', 'skipped']), reason: z.string() }),
    res: shaped<Task>(TaskShape),
  }),
  /** 带到达条件时「录一段给它」：请插件开始录用户接下来的操作（ADR 0093） */
  record: endpoint({
    method: 'POST',
    path: '/tasks/:id/user-action-record/:aid',
    body: z.object({}),
    res: z.object({ info: z.string(), task: Task }),
  }),
}
