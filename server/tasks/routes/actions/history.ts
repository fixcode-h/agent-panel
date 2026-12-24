import { Hono, type Context } from 'hono'
import { randomUUID } from 'node:crypto'
import { Task } from '../../../../shared/schema.ts'
import { aroundMerge } from '../../../turn/changes.ts'
import { undoSpans, type UndoResult } from '../../../turn/spans.ts'
import { settleTurn } from '../../../turn/track.ts'
import { createWorktree } from '../../../exec/worktree.ts'
import type { UndoRest } from '../../../../shared/api-contract/task-actions.ts'
import { earlierSpans, fileSpans } from '../../../../shared/conv-changes.ts'
import { mergedBackText, undoable } from '../../../../shared/turn/merged-back.ts'
import { taskLog } from '../../log.ts'
import { log } from '../../../log.ts'
import { settleBefore, TaskBusyError } from '../../helpers.ts'
import { taskChanges } from '../../../own-changes.ts'
import { t } from '../../../../shared/i18n.ts'
import type { TasksScope } from '../../scope.ts'
import { forkedTask, rewoundTask, userMessageIndex } from '../../../../shared/restore/rewind.ts'
import { readTask } from '../../read.ts'
import { keepCutTurns } from '../../children/cut-turns.ts'
import { recountUnaccepted } from '../../children/unaccepted.ts'
import { restingTask } from '../../../../shared/tasks/resting.ts'
import { keepTurn } from '../../slot.ts'
import { askMerged } from '../../merge/merged-back.ts'
import { changesAfterUndo, saveReverted, undoRest } from './revert.ts'
import { planTaskReview } from './review.ts'
import { trackDirect } from '../conversation/track.ts'

/** 没在执行的对话任务：停着的，或者答完停在等下一句、进程还留着的（restingTask）。分叉、撤回、压缩、审查都要先停下 */
async function quietTask(s: TasksScope, c: Context, chatOnly = true) {
  const id = c.req.param('id')!
  await settleBefore(s.live.get(id))
  const e = s.live.get(id)
  if (e && !restingTask(e.task)) return s.bad(c, t('任务正在执行，请等它完成或先停止'), 409)
  const task = e?.task ?? (await s.store.get(id))
  if (!task) return s.bad(c, t('任务不存在'), 404)
  if (task.imported) return s.bad(c, s.READONLY, 409)
  if (chatOnly && task.mode === 'workflow') return s.bad(c, t('只有对话任务可以这样做'))
  return task
}

/** 关掉停在等下一句的进程（撤回、压缩、审查要动它的会话）：关的时候又开始执行了返回 false */
async function closeResting(s: TasksScope, id: string) {
  const e = s.live.get(id)
  if (e && restingTask(e.task)) await s.closeWaiting(id, e)
  return !s.live.has(id)
}

/** 要占执行位另开一轮的（压缩、审查）：没在执行才行，留着的进程先关掉；下一轮续接同一个会话 */
async function idleTask(s: TasksScope, c: Context, chatOnly = true) {
  const task = await quietTask(s, c, chatOnly)
  if (task instanceof Response || !s.live.has(task.id)) return task
  if (!(await closeResting(s, task.id))) return s.bad(c, t('任务正在执行，请等它完成或先停止'), 409)
  // 关进程会收尾落盘，取收完以后的那份
  return (await s.store.get(task.id)) ?? s.bad(c, t('任务不存在'), 404)
}

/**
 * 撤回时停下这条消息之后开的子对话，返回要归档的和真停下了几个。只停不归档：停要等，等的时候这个对话又开始执行就撤不了，
 * 那时子对话已经归档的话，用户在列表里找不到它们，也不知道是撤回弄的。中途发现又开始执行就不再往下停
 */
async function stopLaterChildren(s: TasksScope, id: string, at: string) {
  const kids = (await s.store.list()).filter((x) => x.parentTaskId === id && x.createdAt >= at && !x.archived)
  let stopped = 0
  for (const k of kids) {
    if (s.live.has(id)) break
    if (s.live.has(k.id)) stopped++
    await s.stopTree(k.id, 'parent').catch(() => {})
  }
  return { ids: kids.map((k) => k.id), stopped }
}

/** 对话截好以后把停下的那几个子对话归档 */
async function archiveChildren(s: TasksScope, ids: string[]) {
  for (const id of ids) {
    const cur = await readTask(s, id)
    if (!cur) continue
    cur.archived = true
    cur.updatedAt = new Date().toISOString()
    await s.store.update(id, cur)
  }
}

/**
 * 分叉出来的顶层对话在哪个目录做：以前一律回到项目目录，和原对话（或同项目别的对话）改同一个目录会互相覆盖。
 * 原对话在独立分支里：从它的分支再开一个（看得到它已经提交的改动，合回原对话合回的那个分支；没提交的改动不带）；
 * 没开的按项目设置的默认（isolateByDefault）决定开不开。开不了（不是 git 仓库、没有提交）就照旧在项目目录里做
 */
async function forkWorktree(s: TasksScope, task: Task, id: string, title: string) {
  if (!task.projectId || task.parentTaskId) return null
  const project = await s.deps.projects.get(task.projectId)
  const from = task.worktree?.state === 'active' ? task.worktree : null
  if (!project || (!from && !project.isolateByDefault)) return null
  try {
    const wt = await createWorktree(from?.path ?? project.path, id, title)
    return from ? { ...wt, baseBranch: from.baseBranch } : wt
  } catch (e) {
    log.info('task', '分叉的对话开不了独立分支，在项目目录里做', { task: id, error: (e as Error).message })
    return null
  }
}

/** 停着的对话上的操作：撤回到某条消息、分叉、压缩上下文、审查改动 */
export function historyRoutes(s: TasksScope): Hono {
  const app = new Hono()
  /**
   * 撤回到某条消息：这条和之后的对话都去掉，下一轮从它之前接着聊；返回被撤回的那条，方便改了再发。
   * files：连同被撤掉那几轮改的文件一起撤（每一轮记下的 turnChanges，和「撤销整个对话」同一套 undoSpans）——
   * 以前只截对话，代码还停在撤掉的那几轮之后，用户要再去「更改」里一个个撤（设计报告的 Agent P0-2）。
   * 撤不干净（之后用户或别的对话又改过同一处）时什么都不动，把冲突交回页面。
   * 被撤掉那几轮里建的计划作废、开的子对话停下并归档：它们是为被撤掉的要求做的，留着会接着往下推。
   * 第一条也能撤：等于清空对话重新开始（会话从头开）
   */
  app.post('/:id/rewind', async (c) => {
    let task = await quietTask(s, c)
    if (task instanceof Response) return task
    const body = (await c.req.json().catch(() => ({}))) as { messageId?: string; files?: boolean }
    // 刚答完时这一轮的改动还在收尾（P4 要问服务器，慢的时候好几秒）：等它记上再算要撤哪些，不然最后一轮改的文件会漏
    if (body.files) {
      await settleTurn(task.id)
      await askMerged(s, task)
      // 上面两步都要等：又开始执行了就不撤
      task = await quietTask(s, c)
      if (task instanceof Response) return task
    }
    const i = userMessageIndex(task, body.messageId)
    if (i < 0) return s.bad(c, t('找不到这条消息'))
    const removed = task.messages[i]
    // 子对话已经合回父对话的几轮撤不了：一轮都没有能撤的就说清楚，不悄悄只撤对话；不连文件一起撤的照常
    const { undo: cut, merged, left } = undoable(task, task.messages.slice(i))
    if (body.files && !cut.turns.length && merged.length) return s.bad(c, mergedBackText(), 409)
    let reverted: string[] = []
    let rest: UndoRest = {}
    let dir = ''
    /** 连文件一起撤掉了的那几轮 */
    let undone: string[] = []
    /**
     * 等的时候对话又跑起来了：不截了（截的是正在跑的那一轮脚下的对话）。已经退回的文件照实记上，再撤一次才不会当成冲突；
     * 做掉了哪些（退回文件、停下 n 个子对话）都说清
     */
    const busyAgain = async (n = 0) => {
      if (reverted.length) await saveReverted(s, task.id, dir, cut.turns, reverted)
      const why = reverted.length
        ? t('撤回的时候对话又开始执行了：文件已经退回，对话没有撤回，等这一轮结束再撤一次')
        : n
          ? t('撤回的时候对话又开始执行了：对话没有撤回，等这一轮结束再撤一次')
          : t('任务正在执行，请等它完成或先停止')
      const kids = t('{why}。后面开的 {n} 个子对话已经停下、没有归档，要接着做就到子对话里点「继续执行」', { why, n })
      return s.bad(c, n ? kids : why, 409)
    }
    if (body.files && cut.turns.length) {
      dir = await s.taskDir(task)
      if (!dir) return s.bad(c, t('任务没有工作目录'), 404)
      let r: UndoResult
      try {
        const files = cut.files.map((f) => f.path)
        const earlier = earlierSpans(task.messages, cut.turns[0], task.baseRef)
        r = await aroundMerge(dir, () => undoSpans(dir, cut.spans, files, earlier, (f) => fileSpans(left, f)), task.id)
      } catch (e) {
        return s.bad(c, t('撤销失败：{error}', { error: (e as Error).message }))
      }
      if (!r.ok) return c.json({ ok: false, conflicts: r.conflicts })
      reverted = r.files
      undone = cut.turns
      rest = undoRest(r)
    }
    // 停在等下一句的先把留着的进程关掉再截（文件撤不干净时走不到这里，什么都没动）。
    // 停子对话之前做：已经又开始执行的，一个子对话都不碰
    if (!(await closeResting(s, task.id))) return busyAgain()
    const kids = await stopLaterChildren(s, task.id, removed.at)
    // 对话怎么截、计划和推送授权怎么撤：同一份（shared/restore/rewind.ts）；子对话截掉的几轮里还要用的改动记录留下来
    const root = task.parentTaskId ? dir || (await s.taskDir(task)) : ''
    const cutAt = (tk: Task, at: number) => {
      const next = rewoundTask(tk, at)
      keepCutTurns(next, tk.messages, root, undone)
      return next
    }
    const changes = reverted.length ? await taskChanges(dir, cutAt(task, i)).catch(() => null) : null
    // 停子对话、算改动都要等：取现在的那份再截，等的时候改的名、置顶不丢
    const now = await s.store.get(task.id)
    const cur = now ? userMessageIndex(now, body.messageId) : -1
    if (!now || cur < 0) return s.bad(c, t('找不到这条消息'))
    if (s.live.has(task.id)) return busyAgain(kids.stopped)
    const cutTask = cutAt(now, cur)
    // 不是 git 的项目没有差异可以重算：按撤掉的文件改「更改」清单
    const updated = await s.store.update(task.id, {
      ...cutTask,
      changes: changes ?? changesAfterUndo(cutTask, reverted),
    })
    await archiveChildren(s, kids.ids)
    await recountUnaccepted(s, task.id)
    taskLog(task.id, '撤回到一条消息', {
      files: reverted.length || undefined,
      children: kids.ids.length || undefined,
    })
    const shown = (await readTask(s, task.id)) ?? updated
    return c.json({ ok: true, task: shown, text: removed.text, attachments: removed.attachments ?? [], ...rest })
  })

  // 从某条消息分叉：新建一个对话，带着到这条消息为止的对话（含它的回复），原对话不动
  app.post('/:id/fork', async (c) => {
    const task = await quietTask(s, c)
    if (task instanceof Response) return task
    const { messageId } = (await c.req.json().catch(() => ({}))) as { messageId?: string }
    const i = userMessageIndex(task, messageId)
    if (i < 0) return s.bad(c, t('找不到这条消息'))
    // 新对话带哪些字段：同一份（shared/restore/rewind.ts）；独立分支在这里按项目设置开
    const fork = forkedTask(task, i, randomUUID)
    const id = randomUUID()
    const forked = await s.store.create({ ...fork, id, worktree: await forkWorktree(s, task, id, fork.title) })
    return c.json(forked, 201)
  })

  // 压缩上下文：让 CLI 把这个对话的会话压缩（不能压缩的 CLI 写一份摘要，下一轮开新会话带上）
  app.post('/:id/compact', async (c) => {
    // 正在回复：现有的 CLI 都没法不打断这一轮就压缩，等这一轮结束（界面上按钮这时是灰的）
    if (s.live.get(c.req.param('id'))?.task.working) return s.bad(c, t('Agent 正在回复，这一轮结束后才能压缩'), 409)
    // 回复完停在等下一句（保活）的由 idleTask 先关掉进程，压缩那一轮再续接会话
    const task = await idleTask(s, c)
    if (task instanceof Response) return task
    // 撤回到第一条的清空了对话，也没有可压缩的
    const talked = task.messages.some((m) => m.role === 'user')
    if (!talked || (!task.sessions[task.agentId] && !task.rewind)) return s.bad(c, t('还没有会话，不需要压缩'))
    const got = s.reserve(task)
    if (!got.fresh) return s.bad(c, t('任务正在执行，请等它完成或先停止'), 409)
    const entry = got.value
    // 不插居中的「压缩上下文」：压缩一开始 runner 就放一行转圈的工具调用，压缩完成换成前后大小
    try {
      return c.json(await s.start(entry, '', false, await s.deps.agents.list(), { kind: 'compact' }))
    } catch (e) {
      s.release(entry)
      throw e
    }
  })

  // 审查改动：能派子任务的对话派一次「评审」，全能对话开评审子对话，直接用 CLI 的由 CLI 自己审（shared/review/ask.ts）；只审查，不改文件
  app.post('/:id/review', async (c) => {
    // 停在等下一句的进程先留着：没有可审的、分支名写错就当场说，不为一句报错把它关掉
    const task = await quietTask(s, c, false)
    if (task instanceof Response) return task
    const body = (await c.req.json().catch(() => ({}))) as { base?: string }
    const agents = await s.deps.agents.list()
    const plan = await planTaskReview(s, task, agents, body.base)
    if ('error' in plan) return s.bad(c, plan.error)
    if (!(await closeResting(s, task.id))) return s.bad(c, t('任务正在执行，请等它完成或先停止'), 409)
    if (!plan.op) {
      // 派评审、开评审子对话：就是替用户发一条消息，完成了的子对话照样重新算进行中（之后可能按意见改）。
      // 和用户自己发的一样挂到父对话的计划上：不挂的话父对话不知道它又动起来了，采纳后改的也没人等着收
      if (task.parentTaskId) await trackDirect(s, task, plan.text)
      try {
        // follow-up-ok: 用户自己点的「审查改动」
        return c.json(await s.followUp(task.id, { text: plan.text, attachments: [], prompt: plan.prompt }))
      } catch (e) {
        if (e instanceof TaskBusyError) return s.bad(c, t('任务正在执行，请等它完成或先停止'), 409)
        throw e
      }
    }
    // 上面查目录、关进程都等过：取现在这份再占执行位，中间不再等别的，两条「审查」请求不会各启动一遍
    const now = await readTask(s, task.id)
    if (!now) return s.bad(c, t('任务不存在'), 404)
    const got = s.reserve(now)
    if (!got.fresh) return s.bad(c, t('任务正在执行，请等它完成或先停止'), 409)
    const entry = got.value
    // 没开起来就把这句拿掉：执行位和存储是同一份任务，留着的话对话里会多一句没人处理的「审查改动」
    const undo = keepTurn(entry.task, [])
    const own = randomUUID()
    const at = new Date().toISOString()
    entry.task.messages.push({ id: own, role: 'user', agentId: '', step: '', text: plan.text, tools: [], at })
    try {
      return c.json(await s.start(entry, plan.text, false, agents, plan.op))
    } catch (e) {
      undo([own])
      s.release(entry)
      throw e
    }
  })
  return app
}
