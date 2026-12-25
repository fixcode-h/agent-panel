/**
 * 「从以前的对话里找」的接口契约（写法见 ./define.ts；服务端 server/knowledge/history/routes.ts）。
 * 找的过程是后台作业：scan 马上返回，找到什么、停在哪由 knowledge-history 这一类变化通知页面重取
 */
import { z } from 'zod'
import { HistoryEdit, HistoryScan, type HistoryView } from '../knowledge/history/types.ts'
import type { Project } from '../schema.ts'
import { endpoint, shaped } from './define.ts'

const View = z.looseObject({
  items: z.array(z.looseObject({ id: z.string(), kind: z.string(), quotes: z.array(z.unknown()) })),
  cost: z.looseObject({}),
  seen: z.number(),
  left: z.number(),
  next: z.number(),
  failed: z.array(z.unknown()),
  by: z.string(),
  blocked: z.string(),
  account: z.boolean(),
  estimate: z.looseObject({}),
})
const view = shaped<HistoryView>(View)

export const knowledgeHistoryContract = {
  view: endpoint({ method: 'GET', path: '/projects/:id/knowledge/history', res: view }),
  /** 开始找（花钱的）；做不了时 400 带原因 */
  scan: endpoint({ method: 'POST', path: '/projects/:id/knowledge/history/scan', body: HistoryScan, res: view }),
  /** 把勾上的记成教训 / 经验；有几条没记下时 failed 写是哪条、为什么 */
  record: endpoint({
    method: 'POST',
    path: '/projects/:id/knowledge/history/record',
    body: z.object({ ids: z.array(z.string()).min(1).max(500) }),
    res: shaped<{ ok: number; failed: { title: string; why: string }[]; project?: Project; view: HistoryView }>(
      z.looseObject({ ok: z.number(), failed: z.array(z.unknown()), view: View }),
    ),
  }),
  edit: endpoint({ method: 'PATCH', path: '/projects/:id/knowledge/history/items/:iid', body: HistoryEdit, res: view }),
}
