/**
 * 任务页以外的会话（UI 设计、AI 创建……）等用户的审批和提问的接口契约（写法见 ./define.ts；服务端 server/asks.ts）
 */
import { z } from 'zod'
import { RequestAnswer } from '../schema.ts'
import { TaskRequest } from '../tasks/request.ts'
import { endpoint } from './define.ts'

const Ok = z.object({ ok: z.literal(true) })

/** 会话的「提问」开关：执行中改也马上生效 */
export const AskFlag = z.object({ scope: z.string().min(1).max(200), askUser: z.boolean() })

export const asksContract = {
  /** 查询参数 scope：哪个会话 */
  list: endpoint({ method: 'GET', path: '/asks', res: z.array(TaskRequest) }),
  answer: endpoint({ method: 'POST', path: '/asks/:id', body: RequestAnswer, res: Ok }),
  /** 提问窗口的关闭：这个问题不回答，这次会话终止 */
  close: endpoint({ method: 'POST', path: '/asks/:id/close', body: z.object({}), res: Ok }),
  flag: endpoint({ method: 'PUT', path: '/asks/flag', body: AskFlag, res: Ok }),
}
