/**
 * 对话实时推送的登记和撤销（写法见 ./define.ts，服务端 server/tasks/push/）。
 * 推送本身走页面事件流 /api/app/events，这里只说「这个页面在看哪个对话、手上是哪个版本」
 */
import { z } from 'zod'
import { endpoint } from './define.ts'

/** 登记的编号由页面自己起，只要在这条连接里不重复；它会拼进事件名，所以限定字符 */
const Sub = z.string().regex(/^[\w-]{1,64}$/)
/** ok 为 false：服务端没有这条连接（面板重启过、连接断在半路），页面要重新连 */
const Done = z.object({ ok: z.boolean() })

export const taskPushContract = {
  /** conn 是 hello 里给的连接 id；rev 是手上那份对话的版本（shared/task.ts 的 taskMessageRev），没有就给空串 */
  open: endpoint({
    method: 'POST',
    path: '/tasks/push/open',
    body: z.object({ conn: z.string().min(1), sub: Sub, task: z.string().min(1), rev: z.string() }),
    res: Done,
  }),
  close: endpoint({
    method: 'POST',
    path: '/tasks/push/close',
    body: z.object({ conn: z.string().min(1), sub: Sub }),
    res: Done,
  }),
}
