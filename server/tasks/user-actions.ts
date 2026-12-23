import { Hono } from 'hono'
/**
 * 等你操作（request_user_action）的服务端：用户点「完成了」「做不了」「跳过」、在输入框交回、停止对话时撤掉。
 * 判定和记录在 shared/user-action.ts；设计见 docs/openspec/changes/user-action-wait/design.md
 */
import { z } from 'zod'
import { t } from '../../shared/i18n.ts'
import { settleWait } from '../../shared/plan/index.ts'
import { subtreeTaskIds } from '../../shared/run/usage.ts'
import { CANCEL_STOPPED, cancelAction, pendingAction } from '../../shared/user-action.ts'
import { taskLog } from './log.ts'
import { settleUserAction } from './user-action-settle.ts'
import { recordArrival, stopArrival, withScene } from './user-arrival.ts'
import type { TasksScope } from './scope.ts'
import { currentTask } from './read.ts'

const Settle = z.object({
  how: z.enum(['done', 'cannot', 'skipped']),
  /** 做不了的原因（必填，Agent 才知道换什么办法） */
  reason: z.string().max(4000).default(''),
})

export function userActionRoutes(s: TasksScope): Hono {
  const app = new Hono()
  // 「完成了」「做不了」「跳过」：记下结果、把那一句推给对话开新的一轮（交回内容走普通的发消息，见 server/tasks/routes/conversation/send.ts）
  app.post('/:id/user-action/:aid', async (c) => {
    const id = c.req.param('id')
    const body = Settle.safeParse(await c.req.json().catch(() => null))
    if (!body.success) return s.bad(c, z.prettifyError(body.error))
    const entry = s.live.get(id)
    // 等你操作时这一轮已经结束：多半不在内存里，从盘上取
    const task = entry?.task ?? (await s.store.get(id))
    if (!task || task.deletedAt) return s.bad(c, t('任务不存在'), 404)
    const r = settleUserAction(task, c.req.param('aid'), body.data.how, { text: body.data.reason })
    if (!r.ok) return s.bad(c, r.error, 409)
    // 在判断到达条件的停掉；用户录了操作就一起交给它
    const recorded = await stopArrival(id)
    if (entry) entry.rev++
    await s.store.update(task.id, task)
    // 交付可能要等这一轮收尾（排到下一轮），不让按钮一直转：后台交，交不出去在对话里留警告
    void s
      .wakeConv(id, withScene(r.prompt, undefined, recorded), { panel: 'action', by: 'user' })
      .catch(s.alertOn(id, 'delivery', t('没能把你的操作结果交给它，发一条消息或点「继续执行」会接着处理')))
    return c.json(await currentTask(s, id))
  })
  // 卡片上「录一段给它」：请判断条件的插件开始录用户接下来的操作，完成时录下的文件交给 Agent
  app.post('/:id/user-action-record/:aid', async (c) => {
    const r = await recordArrival(s, c.req.param('id'), c.req.param('aid'))
    if (!r.ok) return s.bad(c, r.info, 409)
    return c.json({ info: r.info, task: await currentTask(s, c.req.param('id')) })
  })
  return app
}

/**
 * 用户停止对话：这棵树里还在等用户做的事一起撤掉。停止就是「这件事先别干了」，
 * 留着它对话会一直算「等你处理」，停止按钮按了也没变化
 */
export async function cancelUserActions(s: TasksScope, id: string) {
  const all = await s.store.list()
  for (const tid of subtreeTaskIds(all, id)) {
    const first = s.live.get(tid)?.task ?? all.find((x) => x.id === tid)
    if (!first || !pendingAction(first)) continue
    // 先等插件停下再取：取到之后一口气改完写回。等的时候那一轮可能被放弃（换了一份），改在旧的那份上计划就收不了口
    await stopArrival(tid)
    const e = s.live.get(tid)
    const tk = e?.task ?? (await s.store.get(tid))
    const a = tk && cancelAction(tk, CANCEL_STOPPED())
    if (!tk || !a) continue
    settleWait(tk, 'user', a.id, false)
    tk.updatedAt = new Date().toISOString()
    if (e) e.rev++
    taskLog(tid, '停止：撤掉等你操作', { action: a.id })
    await s.store.update(tid, tk)
  }
}

/**
 * 用户在输入框里交回（挂着「交回给」发送）：收口那件事、落盘，返回交给 CLI 时加在用户原文前面的一句。
 * 那件事已经结束（另一个窗口刚点了跳过）就当普通消息发，不拦这次发送
 */
export async function returnUserAction(
  s: TasksScope,
  id: string,
  actionId: string,
  text: string,
  files: { path: string }[],
): Promise<string> {
  const e = s.live.get(id)
  const tk = e?.task ?? (await s.store.get(id))
  if (!tk) return ''
  const r = settleUserAction(tk, actionId, 'returned', { text, files: files.map((f) => f.path) })
  if (!r.ok) return ''
  if (e) e.rev++
  await s.store.update(tk.id, tk)
  return withScene(r.prompt, undefined, await stopArrival(id))
}

export { settleUserAction }
