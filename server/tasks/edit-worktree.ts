import { randomUUID } from 'node:crypto'
import { Task, type Project, type TaskWorktree } from '../../shared/schema.ts'
import { gitHead, gitNumstat } from '../exec/git.ts'
import { makeAlert } from '../../shared/alerts.ts'
import { holdForNextTurn } from '../exec/delivery.ts'
import type { Live } from './types.ts'
import { placedFiles } from '../attachments.ts'
import { createWorktree, ensureWorktree, checkRepo } from '../exec/worktree.ts'
import { carryModuleDocs } from '../exec/carry-docs.ts'
import { existsSync } from 'node:fs'
import { log } from '../log.ts'
import { t } from '../../shared/i18n.ts'
import { isolated } from './helpers.ts'
import { markRebuilt } from './merge/merged-turns.ts'
import type { TasksScope } from './scope.ts'
import { freshTask } from './read.ts'

/** 建好了、还没记到对话上的独立分支：base 是从哪个目录开的，fields 是要一次写进对话的几个字段 */
export interface PreparedWorktree {
  base: string
  fields: { worktree: TaskWorktree } & Pick<Task, 'wantsWorktree' | 'baseRef' | 'baseline'>
}

/**
 * 从对话现在的目录建出独立分支（建不了时返回原因）。改动从分支开出的那一刻算起：原目录里别人没提交的改动不算这个对话的。
 * 只建、不改对话：建分支要等 git 好几步，等的时候对话可能又跑起来了，由调用方核对过再一次写上，不让别人读到写了一半的。
 * 单独导出：用户在共用目录的提醒上点「这个对话开独立分支」（shared-dir-routes.ts）走的是同一段
 */
export async function prepareWorktree(
  s: Pick<TasksScope, 'taskDir'>,
  tk: Task,
): Promise<PreparedWorktree | { error: string }> {
  const base = await s.taskDir({ ...tk, worktree: null })
  let worktree: TaskWorktree
  try {
    worktree = await createWorktree(base, tk.id, tk.title)
  } catch (e) {
    log.warn('task', '开独立分支失败', { task: tk.id, error: (e as Error).message })
    return { error: (e as Error).message }
  }
  // 父对话目录里还没提交的模块文档（开子对话前「文档」写的，第 7 条）一起带进分支：算进基线，不算这个对话的改动，
  // 收尾时随它的提交一起合回
  if (tk.parentTaskId) await carryModuleDocs(base, worktree.path).catch(() => [])
  const baseRef = await gitHead(worktree.path).catch(() => tk.baseRef)
  const baseline = (await gitNumstat(worktree.path, baseRef, placedFiles(tk)).catch(() => null)) ?? {}
  return { base, fields: { worktree, wantsWorktree: false, baseRef, baseline } }
}

/**
 * 子对话的独立分支：同一个父分支上的合并排队、恢复和开出 worktree、begin_edit（要改文件时才开）。
 */
export function createEditWorktree(s: TasksScope) {
  /**
   * 父对话的 CLI 结束了（宽限期到、用户停止、切换 CLI/模型、页面离开后被回收）：
   * 它名下子对话的进程一起结束，不留孤儿。子对话已产出的内容和状态都在，下次发消息会重新启动。
   * 统一在这里做，各个路由只管调用它。
   */
  /**
   * 同一个父对话下的合并 + 编译一个一个来：合并改的是原目录，编译也在那里跑，
   * 排成队就不会互相打断，也相当于一把构建锁
   */
  const mergeChains = new Map<string, Promise<unknown>>()
  const mergeWaiting = new Map<string, number>()
  function mergeLock<T>(rootId: string, fn: () => Promise<T>): Promise<T> {
    const prev = mergeChains.get(rootId) ?? Promise.resolve()
    mergeWaiting.set(rootId, (mergeWaiting.get(rootId) ?? 0) + 1)
    const next = prev
      .catch(() => {})
      .then(fn)
      .finally(() => mergeWaiting.set(rootId, (mergeWaiting.get(rootId) ?? 1) - 1))
    mergeChains.set(
      rootId,
      next.catch(() => {}),
    )
    return next
  }

  /**
   * 独立分支的工作区被回收了（合并完、标记完成、用户手动清理），对话又被继续：
   * 按原来的分支名把工作区建回来再执行，而不是直接报「项目目录不存在」。
   * 分支还在就从它接着改，分支也没了就从现在所在的分支重新开同名分支；合并回哪里也按当前目录重算。
   * 返回空字符串：不用重建或重建好了；返回的是给用户看的失败说明（已经尝试重建、怎么重试）。
   * 没开过独立分支、或者用户主动删除（discarded）的对话不受影响，仍在原目录执行。
   */
  async function restoreWorktree(tk: Task, project: Project): Promise<string> {
    const wt = tk.worktree
    if (!wt || (wt.state !== 'active' && wt.state !== 'merged')) return ''
    if (existsSync(wt.path)) return ''
    // 子对话从父对话现在的目录开、合回那里；顶层对话就是项目目录
    const cwd = (tk.parentTaskId ? await s.worktreeHome(tk, project) : '') || project.path
    try {
      const r = await ensureWorktree(cwd, wt, tk.id, tk.title)
      tk.worktree = r.worktree
      // 以前那几轮在这里撤不了了。用户只是删了目录、分支上还没合的（还是 active）不算
      if (wt.state === 'merged') markRebuilt(tk)
      // 改动从重建这一刻重新算：之前的改动已经合回原分支了
      tk.baseRef = await gitHead(r.worktree.path).catch(() => tk.baseRef)
      tk.baseline = (await gitNumstat(r.worktree.path, tk.baseRef, placedFiles(tk)).catch(() => null)) ?? {}
      tk.updatedAt = new Date().toISOString()
      await s.store.update(tk.id, tk)
      log.info('task', '重建了独立分支的工作区', {
        task: tk.id,
        branch: r.worktree.branch,
        base: r.worktree.baseBranch,
        path: r.worktree.path,
      })
      return ''
    } catch (e) {
      log.warn('task', '重建独立分支的工作区失败', { task: tk.id, error: (e as Error).message })
      return (e as Error).message
    }
  }

  /** 重建失败时按「执行出错」记进对话：错误留得住，用户能照着里面写的重试 */
  function recordWorktreeError(tk: Task, error: string) {
    tk.status = 'failed'
    tk.working = false
    tk.awaitingUser = false
    tk.updatedAt = new Date().toISOString()
    tk.messages.push({
      id: randomUUID(),
      role: 'system',
      agentId: '',
      step: '',
      text: t('执行出错：{error}', { error }),
      tools: [],
      error: true,
      alert: makeAlert('error', error, 'worktree'),
      at: new Date().toISOString(),
    })
  }

  /**
   * 「独立 worktree」模式：子对话第一次执行时只记下「要改文件时开独立分支」，真要改时（begin_edit）
   * 才从父对话所在的目录开，只用来隔离改文件；只是查资料、回答问题的子对话不用开。
   * 不是 Git 仓库（P4、没有版本控制）时退回共用目录，靠认领文件避免冲突
   */
  async function ensureChildWorktree(entry: Live, project: Project | null | undefined) {
    const tk = entry.task
    if (!tk.parentTaskId || !project?.path || tk.worktree || tk.wantsWorktree) return
    if (project.childIsolation !== 'worktree') return
    const base = await s.taskDir({ ...tk, worktree: null })
    try {
      await checkRepo(base)
    } catch (e) {
      log.info('task', '子对话不能开独立分支，共用目录', { task: tk.id, reason: (e as Error).message })
      return
    }
    // 父对话说了它要改代码：现在就开好，第一轮就在分支目录里调研和修改，不用中途换目录重开、重读文件
    if (tk.editFirst) {
      const err = await openWorktree(entry.task)
      if (!err) {
        await s.store.update(tk.id, entry.task)
        log.info('task', '子对话要改代码，开工前先开好独立分支', { task: tk.id, branch: entry.task.worktree?.branch })
        return
      }
      // 开不出来就退回「要改文件时再开」：begin_edit 时会再试一次，失败原因到时候交给它
      log.warn('task', '子对话开工前没能开独立分支，改成要改文件时再开', { task: tk.id, error: err })
    }
    entry.task.wantsWorktree = true
    await s.store.update(tk.id, entry.task)
  }

  /** 执行位上的对话自己开（begin_edit、开工前）：这一轮就是它在等，建好直接记上 */
  async function openWorktree(tk: Task): Promise<string> {
    const r = await prepareWorktree(s, tk)
    if ('error' in r) return r.error
    Object.assign(tk, r.fields)
    return ''
  }

  /** 还在执行或正在启动的子对话 */
  async function busyChildren(parentId: string) {
    return (await s.store.childrenOf(parentId))
      .map((x) => freshTask(s, x))
      .filter((x) => x.working || s.startQueue.has(x.id))
  }

  /**
   * 对话要改文件了：从它现在的目录开独立分支，这一轮结束后在新目录里接着做。
   * 能跨目录续接会话的 CLI（resumeAnyDir）带着原会话过去，其余开新会话、带上之前的对话
   */
  async function beginEdit(entry: Live, changed: (f?: boolean) => void): Promise<{ ok: boolean; info: string }> {
    const tk = entry.task
    if (isolated(tk)) return { ok: true, info: `已经在独立分支 ${tk.worktree!.branch} 里，直接改` }
    // 父对话的目录是子对话合并、编译的地方：有子对话在跑时父对话自己不改，交给子对话
    const busy = await busyChildren(tk.id)
    if (busy.length)
      return {
        ok: false,
        info: `现在有子对话在执行（${busy.map((k) => `「${k.title}」`).join('、')}），你不能自己改文件：用 send_to_conversation 交给相关的子对话，或者 create_conversation 新建一个。`,
      }
    const base = await s.taskDir({ ...tk, worktree: null })
    const err = await openWorktree(tk)
    if (err) return { ok: false, info: `开独立分支失败：${err}\n先不要改文件，把情况告诉用户。` }
    const wt = tk.worktree!
    // 对话里不另记居中提示：begin_edit 这次工具调用本身显示成「开独立分支 分支名」，AI 的回复不被截断。
    // 这一轮结束后马上接着做：这里只登记交给新会话的要求（不记进对话）
    holdForNextTurn(tk.id, {
      id: randomUUID(),
      role: 'user',
      agentId: '',
      step: '',
      // 说清新旧两个目录：续接原会话时上下文里全是原目录的路径，不点明的话容易照着旧路径改回原目录。
      // 要改的文件得重读：分支是从提交检出的（原目录没提交的改动不在这里），CLI 改文件前也要求在这个路径上读过；
      // 只说「不用重查」的话，模型分不清哪些该读，干脆全部重读
      text: [
        `（面板）已经开好独立分支 ${wt.branch}，你现在在它的目录 ${wt.path} 里（原目录 ${base}）。接着刚才的任务开始修改：`,
        `- 之后读文件、改文件、跑命令都用这个目录里的路径，不要再改原目录里的文件。`,
        `- 这个目录是从原分支最新的提交检出的，原目录里没提交的改动不在这里。改哪个文件之前先在这里读一遍那个文件。`,
        `- 已经查清楚的（没打算改的文件、搜过的代码、项目结构和配置）不用再查一遍，确实要看具体内容时再读。`,
      ].join('\n'),
      tools: [],
      at: new Date().toISOString(),
    })
    changed(true)
    log.info('task', '对话开了独立分支', { task: tk.id, branch: wt.branch })
    return {
      ok: true,
      info: `已开独立分支 ${wt.branch}（目录 ${wt.path}）。现在用一两句写下已经查到的情况和打算怎么改，然后马上结束这一轮，不要在当前目录改任何文件；面板会切到独立分支的目录里，带上这段对话接着做。`,
    }
  }

  return { beginEdit, ensureChildWorktree, mergeLock, recordWorktreeError, restoreWorktree }
}
