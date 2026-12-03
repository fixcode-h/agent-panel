import { Hono } from 'hono'
/**
 * 方案子对话的确认（ADR 0095）：用户在审阅弹窗里确认方案 / 文档定稿，或带着标注退回。
 * 和诊断报告一样只记决定、返回交给子对话的话；页面再把这段话作为用户消息发给子对话，这里不另写一套投递
 */
import { z } from 'zod'
import { t } from '../../../shared/i18n.ts'
import { DesignDecision, decideDesign } from '../../../shared/design-child/index.ts'
import type { TasksScope } from '../scope.ts'
import { readTask } from '../read.ts'

export function designRoutes(s: TasksScope): Hono {
  const app = new Hono()
  app.post('/:id/design', async (c) => {
    const body = DesignDecision.safeParse(await c.req.json())
    if (!body.success) return s.bad(c, z.prettifyError(body.error))
    const id = c.req.param('id')
    const entry = s.live.get(id)
    const task = await readTask(s, id)
    if (!task) return s.bad(c, t('任务不存在'), 404)
    const r = decideDesign(task, body.data)
    if (!r.ok) return s.bad(c, t('这一版已经处理过了'), 409)
    task.updatedAt = new Date().toISOString()
    if (entry) entry.rev++
    const saved = await s.store.update(task.id, task)
    return c.json({ task: saved ?? task, message: r.message })
  })
  return app
}
