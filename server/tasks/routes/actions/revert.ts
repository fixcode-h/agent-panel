import { Hono, type Context } from 'hono'
import { z } from 'zod'
import { gitNumstat, gitRevertFile } from '../../../exec/git.ts'
import { aroundMerge } from '../../../turn/changes.ts'
import { undoSpans, type UndoResult } from '../../../turn/spans.ts'
import { changeList, convChanges, earlierSpans, fileSpans, parseScope } from '../../../../shared/conv-changes.ts'
import { setChild } from '../../../../shared/children/task-child.ts'
import { mergedBack, mergedBackText, undoable } from '../../../../shared/turn/merged-back.ts'
import { turnRecords } from '../../../../shared/turn/turn-records.ts'
import { currentRound } from '../../../../shared/turn-outputs/pick.ts'
import type { UndoRest } from '../../../../shared/api-contract/task-actions.ts'
import type { Task, TurnChanges } from '../../../../shared/schema.ts'
import { taskLog } from '../../log.ts'
import { taskChanges } from '../../../own-changes.ts'
import { applyFixesInDir } from '../../../files.ts'
import { FixApplyInput } from '../../../../shared/diagnosis.ts'
import { t } from '../../../../shared/i18n.ts'
import { taskInTurn, restingTask } from '../../../../shared/tasks/resting.ts'
import { unkeptWhy } from '../../../../shared/turn/unkept.ts'
import type { TasksScope } from '../../scope.ts'
import { settleBefore } from '../../helpers.ts'
import { currentTask, idleTask, readTask } from '../../read.ts'
import { afterUndo, askMerged } from '../../merge/merged-back.ts'
import { undoRef } from '../../merge/merged-turns.ts'

/** 撤掉之后还要告诉用户的：没有留底没动的、P4 那边没跟上的、还要先 resolve 的 */
export const undoRest = (r: UndoRest): UndoRest => ({
  ...(r.left?.length ? { left: r.left } : {}),
  ...(r.note ? { note: r.note } : {}),
  ...(r.resolve?.length ? { resolve: r.resolve } : {}),
})

/**
 * 不是 git 的项目没有差异可以重算「更改」清单：撤掉的文件按还没撤的几轮改，一轮都不剩的去掉。
 * tk 是标好撤了什么、截好对话之后的样子
 */
export function changesAfterUndo(tk: Pick<Task, 'messages' | 'changes' | 'child'>, undone: string[]) {
  const rest = new Map(convChanges(turnRecords(tk)).files.map((f) => [f.path, f]))
  return tk.changes.flatMap((c) => (undone.includes(c.path) ? (rest.get(c.path) ?? []) : [c]))
}

/**
 * 文件撤完之后记进对话：重算改动，turns 是撤掉的那几轮、标上「已撤销」，undone 是撤掉的文件。
 * only：只单独撤了 undone 这几个，那几轮别的文件没动，不能整轮标成撤销。
 * 撤文件、重算都要等 git，等的时候用户可能又说了话、改了名：取现在的那份，只改这两样
 */
export async function saveReverted(
  s: TasksScope,
  id: string,
  dir: string,
  turns: string[],
  undone: string[],
  only = false,
) {
  const at = new Date().toISOString()
  const before = await readTask(s, id)
  const mark = (ch: TurnChanges): TurnChanges => {
    if (!only) return { ...ch, revertedAt: at }
    const mine = undone.filter((f) => ch.files.some((x) => x.path === f))
    return mine.length ? { ...ch, undone: [...new Set([...(ch.undone ?? []), ...mine])], undoneAt: at } : ch
  }
  for (const m of before?.messages ?? []) if (m.turnChanges && turns.includes(m.id)) m.turnChanges = mark(m.turnChanges)
  // 撤回时截掉、文件留着的那几轮也撤得到（单独撤一个文件）
  const cut = before?.child?.cutTurns
  if (before && cut?.some((c) => turns.includes(c.id)))
    setChild(before, {
      cutTurns: cut.map((c) => (turns.includes(c.id) ? { ...c, turnChanges: mark(c.turnChanges) } : c)),
    })
  const changes = before && (await taskChanges(dir, before).catch(() => null))
  const tk = await readTask(s, id)
  if (!tk) return null
  tk.changes = changes ?? changesAfterUndo(tk, undone)
  const entry = s.live.get(id)
  if (entry) entry.rev++
  const saved = await s.store.update(id, tk, { now: true })
  if (!saved) return null
  await afterUndo(s, id)
  return idleTask(s, (await readTask(s, id)) ?? saved)
}

/**
 * 现在能不能撤这个对话改的文件，撤一个文件、一轮、整个对话共用这一份，和页面上按钮灰不灰（taskInTurn）、撤回是同一个口径：
 * 答完停在等下一句时进程还在，但没人在改文件，可以撤；正在回复、停下等子任务、派出的步骤还在跑的会抢着写同一批文件，不行
 */
async function restedTask(s: TasksScope, c: Context): Promise<Task | Response> {
  const id = c.req.param('id')!
  // 刚结束、还在落盘的等它收完：页面上已经停了，这时点撤销不该被当成正在执行
  await settleBefore(s.live.get(id))
  const e = s.live.get(id)
  const tk = await currentTask(s, id)
  if (!tk) return s.bad(c, t('任务不存在'), 404)
  if (tk.imported) return s.bad(c, s.READONLY, 409)
  // 占着执行位、状态还没改过来的也算在执行
  if ((e && !restingTask(e.task)) || taskInTurn(tk)) return s.bad(c, t('对话正在执行，等这一轮结束后再撤销'), 409)
  return tk
}

/** 要撤的那个对话。子对话先问清楚合没合回父对话；问 git 要等，等完再看一次有没有又开始执行，取现在的那份 */
async function undoTask(s: TasksScope, c: Context) {
  const tk = await restedTask(s, c)
  if (tk instanceof Response) return tk
  await askMerged(s, tk)
  return restedTask(s, c)
}

/** 改文件的操作：应用排查结论的修复，撤销一个文件、一轮、整个对话的改动 */
export function revertRoutes(s: TasksScope): Hono {
  const app = new Hono()
  /**
   * 排查结论的「应用这 N 处修改」：在被分析的那个对话的工作目录里按原文替换（分析的就是它的代码，
   * 它有独立分支时 taskDir 给的是 worktree）；和对话无关的排查（没有 analysisOf）改分析对话自己的目录。
   * 被分析的对话找不到了不退回别的目录：改错地方比不改更糟，报出来让用户自己处理
   */
  app.post('/:id/apply-fixes', async (c) => {
    const body = FixApplyInput.safeParse(await c.req.json().catch(() => null))
    if (!body.success) return s.bad(c, z.prettifyError(body.error))
    const tk = await currentTask(s, c.req.param('id'))
    if (!tk) return s.bad(c, t('任务不存在'), 404)
    const of = tk.analysis?.of
    const owner = of && of !== tk.id ? await currentTask(s, of) : tk
    if (!owner) return s.bad(c, t('被分析的对话已经不在了，不知道该改哪个目录'), 404)
    // 正在动手的对话可能也在改这几个文件，两边一起写会互相覆盖
    if (owner.working) return s.bad(c, t('「{title}」正在执行，等这一轮结束后再应用', { title: owner.title }), 409)
    let dir: string
    try {
      dir = await s.readableDir(owner.id)
    } catch (e) {
      return s.bad(c, (e as Error).message, (e as { status?: 400 | 404 }).status ?? 400)
    }
    return c.json({ dir, results: await applyFixesInDir(dir, body.data.fixes) })
  })

  // 撤销一个文件的改动：恢复成任务开始时的样子；子对话合回过的，恢复成上次合回的样子
  app.post('/:id/revert', async (c) => {
    const tk = await undoTask(s, c)
    if (tk instanceof Response) return tk
    const id = tk.id
    const { path: file } = (await c.req.json().catch(() => ({}))) as { path?: string }
    if (!file || !changeList(tk).some((x) => x.path === file)) return s.bad(c, t('这个文件不在任务的改动里'))
    const dir = await s.taskDir(tk)
    if (!dir) return s.bad(c, t('任务没有工作目录'), 404)
    let r: UndoResult = { ok: true, files: [file] }
    // 已经合回父对话的几轮不在里面：只撤得到上次合回的样子，那几轮不能跟着记成撤掉了，不然卡片、右栏上就没有它了。
    // 撤回时截掉、文件留着的那几轮要算上：清单里还列着它们改的
    const turns = turnRecords(tk)
    const { undo: ch } = undoable(tk, turns)
    try {
      if ((await gitNumstat(dir, tk.baseRef).catch(() => null)) === null) {
        // 不是 git 的项目：按每一轮的留底撤（ADR 0112），用户自己之后又改的地方保留
        const why = ch.unkept.find((x) => x.path === file)?.why
        if (why) return s.bad(c, unkeptWhy(why))
        if (!ch.turns.length || !ch.files.some((x) => x.path === file))
          return s.bad(c, t('项目不是 git 仓库，这个对话也没有给它留底，没法知道改动前的内容，不能自动撤销'))
        r = await undoSpans(dir, fileSpans(turns, file), [file])
        if (!r.ok) return c.json(r)
      } else if (file in tk.baseline)
        return s.bad(c, t('这个文件在任务开始前就有没提交的改动，撤销会一起丢掉，请在编辑器里手动处理'))
      else {
        const ref = await undoRef(dir, tk, file)
        if (!ref) return s.bad(c, mergedBackText(), 409)
        await aroundMerge(dir, () => gitRevertFile(dir, ref, file), id)
      }
    } catch (e) {
      return s.bad(c, t('撤销失败：{error}', { error: (e as Error).message }))
    }
    return c.json({
      ok: true,
      task: await saveReverted(s, id, dir, ch.turns, [file], true),
      files: [file],
      ...undoRest(r),
    })
  })

  // 撤销一轮的改动（总结下面「已更改 N 个文件」的撤销）：只撤这一轮自己改的，之后用户或后面几轮又改的保留；
  // 有文件撤不干净（同一处后来又改过）时一个都不动，把冲突的文件和原因交回页面
  app.post('/:id/turn-revert', async (c) => {
    const { msg } = (await c.req.json().catch(() => ({}))) as { msg?: string }
    const tk = await undoTask(s, c)
    if (tk instanceof Response) return tk
    const id = tk.id
    const m = tk.messages.find((x) => x.id === msg)
    const ch = m?.turnChanges
    if (!m || !ch) return s.bad(c, t('这一轮没有记下改动'), 404)
    const files = ch.files.map((f) => f.path).filter((f) => !ch.undone?.includes(f))
    if (ch.revertedAt || (ch.files.length && !files.length)) return s.bad(c, t('这一轮的改动已经撤销过了'), 409)
    if (mergedBack(tk, m)) return s.bad(c, mergedBackText(), 409)
    const dir = await s.taskDir(tk)
    if (!dir) return s.bad(c, t('任务没有工作目录'), 404)
    let r: UndoResult
    try {
      const earlier = earlierSpans(tk.messages, m.id, tk.baseRef)
      r = await aroundMerge(dir, () => undoSpans(dir, ch.spans, files, earlier), id)
    } catch (e) {
      return s.bad(c, t('撤销失败：{error}', { error: (e as Error).message }))
    }
    if (!r.ok) return c.json({ ok: false, conflicts: r.conflicts })
    taskLog(id, '撤销了一轮的改动', { message: m.id, files: r.files.length })
    const task = await saveReverted(s, id, dir, [m.id], r.files)
    return c.json({ ok: true, task, files: r.files, ...undoRest(r) })
  })

  // 撤销整个对话的改动（对话停下后最后面那张改动卡片的撤销）：各轮从后往前一起撤，规则和撤一轮相同——
  // 之后用户自己又改的保留，有文件撤不干净时一个都不动，把冲突交回页面。子对话已经合回父对话的几轮不撤
  app.post('/:id/conv-revert', async (c) => {
    const tk = await undoTask(s, c)
    if (tk instanceof Response) return tk
    const id = tk.id
    // scope=round：改动卡片切在「这一轮」时的「撤销这一轮」，只撤用户最后一次发话以后的几轮
    const { scope } = (await c.req.json().catch(() => ({}))) as { scope?: unknown }
    const round = parseScope(scope) === 'round'
    const { undo: ch, merged, left } = undoable(tk, round ? currentRound(tk.messages) : tk.messages)
    if (!ch.turns.length && merged.length) return s.bad(c, mergedBackText(), 409)
    if (!ch.turns.length) return s.bad(c, round ? t('这一轮没有要撤销的改动') : t('这个对话没有要撤销的改动'), 404)
    const dir = await s.taskDir(tk)
    if (!dir) return s.bad(c, t('任务没有工作目录'), 404)
    let r: UndoResult
    try {
      const files = ch.files.map((f) => f.path)
      const earlier = earlierSpans(tk.messages, ch.turns[0], tk.baseRef)
      r = await aroundMerge(dir, () => undoSpans(dir, ch.spans, files, earlier, (f) => fileSpans(left, f)), id)
    } catch (e) {
      return s.bad(c, t('撤销失败：{error}', { error: (e as Error).message }))
    }
    if (!r.ok) return c.json({ ok: false, conflicts: r.conflicts })
    taskLog(id, round ? '撤销了这一轮的改动' : '撤销了整个对话的改动', {
      turns: ch.turns.length,
      files: r.files.length,
    })
    const task = await saveReverted(s, id, dir, ch.turns, r.files)
    return c.json({ ok: true, task, files: r.files, ...undoRest(r) })
  })
  return app
}
