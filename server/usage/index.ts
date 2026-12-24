import { Hono, type Context } from 'hono'
import type { Task } from '../../shared/schema.ts'
import { CLIS } from '../../shared/clis.ts'
import { UsageQuery, periodStart, shiftPeriod, usageReport } from '../../shared/usage.ts'
import { currentSpend } from './cap.ts'
import { ledgerFor } from './ledger.ts'

/**
 * 用量统计接口：把各任务每轮执行的 token 按天 / 周 / 月聚合后给设置页。
 * 聚合在服务端做（任务多时前端只拿几十个桶，不会把全部任务传给浏览器）。
 */
export function usageApi(deps: {
  /** 所有任务的列表（和任务页用的是同一份数据） */
  tasks: { list(): Promise<Task[]> }
}) {
  const routes = new Hono()
  const bad = (c: Context, error: string) => c.json({ error }, 400)

  routes.get('/', async (c) => {
    const grain = UsageQuery.grain(c.req.query('grain'))
    const count = UsageQuery.count(c.req.query('count'), grain)
    const groupBy = UsageQuery.group(c.req.query('groupBy'))
    try {
      const now = new Date()
      // 不在对话轮次里的（一次性小活、流程节点）只记在账本里，按同一段时间取
      const days = await ledgerFor(shiftPeriod(grain, periodStart(grain, now), 1 - count), now)
      return c.json(usageReport(await deps.tasks.list(), { grain, count, groupBy, clis: CLIS }, now, undefined, days))
    } catch (e) {
      return bad(c, (e as Error).message)
    }
  })

  // 全局上限用到哪了（契约 usageContract.spend）
  routes.get('/spend', async (c) => {
    try {
      return c.json(await currentSpend())
    } catch (e) {
      return bad(c, (e as Error).message)
    }
  })

  return { routes }
}
