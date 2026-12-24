import { Hono } from 'hono'
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { RequestAnswer } from '../../../../shared/schema.ts'
import { taskActionsContract } from '../../../../shared/api-contract/task-actions.ts'
import { trackWait } from '../../../../shared/task.ts'
import { releaseAskFirst } from '../../../../shared/plan/ask-first.ts'
import { answerRequest } from '../../../exec/requests.ts'
import { t } from '../../../../shared/i18n.ts'
import type { TasksScope } from '../../scope.ts'
import { flowAskAgain } from '../../flow-ask.ts'

/** 回答：子对话交给父对话决定的提问、工作流停下以后才答的「待你决定」、Agent 的权限确认和提问 */
export function answerRoutes(s: TasksScope): Hono {
  const app = new Hono()
  // 回答子对话交给父对话决定的提问：直接把决定交给子对话，或者交给父对话的 AI 决定
  app.post('/:id/child-asks/:mid', async (c) => {
    const body = z
      .object({ answer: z.string().default(''), delegate: z.boolean().default(false) })
      .safeParse(await c.req.json())
    if (!body.success) return s.bad(c, z.prettifyError(body.error))
    const answer = body.data.answer.trim()
    if (!answer && !body.data.delegate) return s.bad(c, t('回答是空的'))
    const r = await s.answerChildAsk(c.req.param('id'), c.req.param('mid'), answer, body.data.delegate)
    if ('error' in r) return s.bad(c, r.error ?? '')
    // 带上 nudge：交给父对话决定时到底叫没叫起来，界面据此显示结果或原因（不能只写日志）
    return c.json({ task: r.task, nudge: 'nudge' in r ? r.nudge : undefined })
  })

  // 工作流运行停下以后才回答「待你决定」：按这个选择再做一次（退回到提问的节点重跑，或发给发起它的对话）
  app.post('/:id/flow-ask/:mid/again', async (c) => {
    const body = taskActionsContract.flowAskAgain.body.safeParse(await c.req.json())
    if (!body.success) return s.bad(c, z.prettifyError(body.error))
    const r = await flowAskAgain(s, c.req.param('id'), c.req.param('mid'), body.data.answers)
    return 'error' in r ? s.bad(c, r.error, r.status) : c.json(r)
  })

  // 回答 Agent 的请求：允许 / 拒绝一个操作，或者回答问题
  app.post('/:id/requests/:rid', async (c) => {
    const e = s.live.get(c.req.param('id'))
    const body = RequestAnswer.safeParse(await c.req.json())
    if (!body.success) return s.bad(c, z.prettifyError(body.error))
    const asked = e?.task.requests.find((r) => r.id === c.req.param('rid'))
    if (!e || !answerRequest(e.task, c.req.param('rid'), body.data, randomUUID))
      return s.bad(c, t('这个请求已经结束了'), 404)
    // 计划停在「先问用户」、Agent 用提问卡问的：答了就是用户发话了。停下以前就弹着的问的是别的事，不算
    if (asked?.kind === 'question' && body.data.allow) releaseAskFirst(e.task, { since: asked.at })
    e.task.updatedAt = new Date().toISOString()
    trackWait(e.task)
    await s.store.update(e.task.id, e.task)
    return c.json(e.task)
  })
  return app
}
