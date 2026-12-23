import { Hono } from 'hono'
import { z } from 'zod'
import { taskPushContract } from '../../../shared/api-contract/task-push.ts'
import { taskPushEvent } from '../../../shared/live/task-push.ts'
import { log } from '../../log.ts'
import { onPageClose, pageOpen, sendPage } from '../../page-events.ts'
import type { TasksScope } from '../scope.ts'
import { pushTask } from './source.ts'

/**
 * 对话的实时推送（ADR 0063）：挂在页面事件流 /api/app/events 上，不单开连接。浏览器对同一地址最多 6 条
 * HTTP/1.1 连接，以前每个对话另占一条，开到第三个标签页整个面板就卡死。
 *
 * 页面用连接 id（hello 里给的）登记「我在看哪个对话、手上是哪个版本」，一个页面可以同时看好几个
 * （右栏的子对话、AI 分析窗口，甚至同一个对话两处），按页面自己起的登记编号区分。连接断了就停掉它的全部循环。
 */
export function createTaskPush(s: TasksScope) {
  /** 连接 id → 登记编号 → 停掉它的循环 */
  const open = new Map<string, Map<string, AbortController>>()

  function stop(conn: string, sub: string) {
    const subs = open.get(conn)
    subs?.get(sub)?.abort()
    subs?.delete(sub)
    if (!subs?.size) open.delete(conn)
  }

  async function run(conn: string, sub: string, id: string, rev: string) {
    const ac = new AbortController()
    const subs = open.get(conn) ?? new Map<string, AbortController>()
    open.set(conn, subs.set(sub, ac))
    const event = taskPushEvent(sub)
    try {
      await pushTask(s, id, rev, (p) => (ac.signal.aborted ? Promise.resolve() : sendPage(conn, event, p)), ac.signal)
    } catch (e) {
      const error = (e as Error).message
      log.warn('events', '对话的实时推送出错', { task: id, error })
      // 以前出错是整条连接断开、浏览器自己重连；现在连接是共用的，告诉页面过一会儿重新登记
      if (!ac.signal.aborted) await sendPage(conn, event, { kind: 'error', error })
    } finally {
      // 同一个编号可能已经重新登记过：只清自己这一份
      if (open.get(conn)?.get(sub) === ac) stop(conn, sub)
    }
  }

  onPageClose((conn) => {
    for (const sub of [...(open.get(conn)?.keys() ?? [])]) stop(conn, sub)
  })

  const routes = new Hono()
  routes.post('/push/open', async (c) => {
    const p = taskPushContract.open.body.safeParse(await c.req.json().catch(() => null))
    if (!p.success) return s.bad(c, z.prettifyError(p.error))
    const { conn, sub, task, rev } = p.data
    // 连接已经断了就不起循环：断开时的清理已经跑过，这时登记上就没人停它了
    if (!pageOpen(conn)) return c.json({ ok: false })
    // 同一个编号再登记一次：从新的版本重新推（页面发现漏了一段时这样重取）
    stop(conn, sub)
    void run(conn, sub, task, rev)
    return c.json({ ok: true })
  })
  routes.post('/push/close', async (c) => {
    const p = taskPushContract.close.body.safeParse(await c.req.json().catch(() => null))
    if (!p.success) return s.bad(c, z.prettifyError(p.error))
    stop(p.data.conn, p.data.sub)
    return c.json({ ok: pageOpen(p.data.conn) })
  })
  return {
    routes,
    /** 正在推的有几个（测试核对有没有漏停的） */
    size: () => [...open.values()].reduce((n, m) => n + m.size, 0),
  }
}
