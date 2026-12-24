import { setChild } from '../../shared/children/task-child.ts'
import { randomUUID } from 'node:crypto'
import { Task, type Project } from '../../shared/schema.ts'
import { childHoldsOf } from '../../shared/task.ts'
import { cancelWait } from '../exec/steering.ts'
import { CHATS_DIR } from '../store.ts'
import { mergeSidesText, mergeWorktree, removeWorktree } from '../exec/worktree.ts'
import { worktreeStatus } from '../exec/worktree-status.ts'
import { rm } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { log } from '../log.ts'
import { t } from '../../shared/i18n.ts'
import { markWrapUp } from '../../shared/plan/index.ts'
import { isolated } from './helpers.ts'
import type { TasksScope } from './scope.ts'
import { undoneSince } from '../../shared/turn/undone.ts'
import type { WorktreeStatus } from '../exec/worktree-status.ts'
import { currentTask, freshTask, readTask } from './read.ts'
import { branchStatus } from './branch-status.ts'
import { emptiedBranch } from './merge/nothing-left.ts'
import { afterBranchMerged, noteBranchStatus } from './merge/merged-back.ts'

/**
 * 对话的工作目录和独立分支：取目录、列出 / 合并 / 丢弃独立分支、删除对话时清理分支。
 */
export function registerWorktreeRoutes(s: TasksScope) {
  /**
   * 任务的工作目录：项目目录，聊天是它自己的目录。
   * 子对话不建独立分支：父对话在独立分支里时用父的那个目录（旧版本建过独立分支的子对话仍用自己的）
   */
  const taskDir = async (
    tk: Pick<Task, 'worktree' | 'projectId' | 'id'> & { parentTaskId?: string },
  ): Promise<string> => {
    if (isolated(tk)) return tk.worktree!.path
    if (tk.parentTaskId) {
      const parent = await readTask(s, tk.parentTaskId)
      if (parent && isolated(parent) && existsSync(parent.worktree!.path)) return parent.worktree!.path
    }
    return tk.projectId ? ((await s.deps.projects.get(tk.projectId))?.path ?? '') : path.join(CHATS_DIR, tk.id)
  }

  /** 独立分支合回去的目录：子对话合进父对话的目录（父也在独立分支时是父的那个），顶层对话合进项目目录 */
  async function worktreeHome(tk: Task, project: Project) {
    const parent = tk.parentTaskId ? await readTask(s, tk.parentTaskId) : null
    return parent ? (await taskDir(parent)) || project.path : project.path
  }

  /**
   * 正在动手（不是停在等下一句）的对话不能动它的独立分支，免得 Agent 还在往里写。
   * 占住了执行位、还在启动的也算（done 还没赋值，见 index.ts 的 reserve）：working 要等启动时才标上，
   * 这一小段里合并、删除都放得过去，删了的话新一轮就在一个没了的目录里开工
   */
  const busyWith = (id: string) => {
    const entry = s.live.get(id)
    return !!entry && (!!entry.task.working || !entry.done)
  }

  /**
   * 改动撤光收掉、分支删了的（重新打开、还没说话的也是）：什么都没合回去，不能凭「分支不在了」就当成合过。
   * 撤光以后又改过、合回去了才删的分支不算：重做的都在原分支里。这要看每一轮的记录，列表里那份只有摘要，得读完整的
   */
  async function undoneGone(tk: Task, st: WorktreeStatus | null | undefined) {
    if (tk.child?.droppedAt) return true
    if (!tk.child?.undoneAt || !st || st.exists || st.branch) return false
    return !!undoneSince((await readTask(s, tk.id)) ?? tk)
  }

  /**
   * 这个对话和它名下子对话的独立分支，带上 git 里的实际情况（有没有合进原分支、几个提交没合、几个文件没提交）。
   * 合并编译、AI 合并都会改变这些，所以每次现查，不存在任务上
   */
  s.routes.get('/:id/worktrees', async (c) => {
    const id = c.req.param('id')!
    const tk = await currentTask(s, id)
    if (!tk) return s.bad(c, t('任务不存在'), 404)
    const project = tk.projectId ? await s.deps.projects.get(tk.projectId) : null
    const kids = (await s.store.childrenOf(id)).map((k) => freshTask(s, k))
    const list = [tk, ...kids].filter((x) => x.worktree)
    const items = await Promise.all(
      list.map(async (x) => {
        let wt = x.worktree!
        // 查不出来（git 报错、超时）不当成已合并，也不让整个列表失败：这一行带上原因，界面照实说
        let unreadable = ''
        const st =
          project && wt.state === 'active'
            ? await branchStatus(s, x.id, project.path, wt).catch((e: Error) => {
                unreadable = e.message
                return null
              })
            : null
        // 不经面板合的（父对话自己 git merge、用户在终端里合）、合了又退掉的没有别的地方知道，查分支状态时顺手核对
        if (st && project) await noteBranchStatus(s, x, project, st)
        // 查的时候刚好被回收了：按现在的记录说
        if (st === undefined) wt = (await readTask(s, x.id))?.worktree ?? wt
        const gone = await undoneGone(x, st)
        const merged = !gone && (st ? st.merged : wt.state === 'merged')
        return {
          taskId: x.id,
          title: x.title,
          // 列表按创建时间排，前端不再依赖接口返回的顺序
          createdAt: x.createdAt,
          child: x.id !== id,
          working: !!x.working,
          branch: wt.branch,
          baseBranch: wt.baseBranch,
          path: wt.path,
          state: wt.state,
          note: wt.note,
          home: project && wt.state === 'active' ? await worktreeHome(x, project) : '',
          exists: st?.exists ?? false,
          ahead: st?.ahead ?? 0,
          dirty: st?.dirty ?? 0,
          merged,
          // 改动撤光过、git 说没合回的：分支里还有没有东西（只剩互相抵消的提交算没有），界面据此说「都撤掉了」还是「还没合回」
          emptied:
            gone ||
            (st && !st.merged && !!x.child?.undoneAt && (await emptiedBranch(s, x).catch(() => false))) ||
            undefined,
          unreadable: unreadable || undefined,
          // 已经合回去了却还留着目录（计划、后台命令、提问、这一轮还没完）：把原因带到分支状态行上
          holds:
            x.id === id
              ? undefined
              : childHoldsOf(freshTask(s, x), {
                  background: s.pendingJobs(x.id),
                  merged,
                }),
        }
      }),
    )
    return c.json({ items })
  })

  /**
   * 合并独立分支：没提交的改动先提交到任务分支，再合进开分支的那个目录（原分支）。
   * 合完分支和目录都留着，对话还能接着在里面改；不要了再单独删除。
   */
  s.routes.post('/:id/worktree/merge', async (c) => {
    const id = c.req.param('id')!
    if (busyWith(id)) return s.bad(c, t('对话正在执行，等这一轮结束后再合并'), 409)
    const tk = await currentTask(s, id)
    if (!tk) return s.bad(c, t('任务不存在'), 404)
    if (!isolated(tk)) return s.bad(c, t('这个任务没有待处理的独立分支'))
    const project = await s.deps.projects.get(tk.projectId)
    if (!project) return s.bad(c, t('任务所属的项目已经不存在'))
    // 改动都撤掉了、分支里也没有别的：合了也没东西，还会当成合回过、让排在后面的开始
    if (await emptiedBranch(s, tk))
      return s.bad(c, t('它的改动都撤掉了，没有要合并的：要重做就发消息告诉它，不做了就去父对话右栏点「解决」'), 409)
    // 子对话已经请父对话收尾：用户在界面上点合并就是替父对话收尾，走同一条路（合回、标完成、删分支）
    if (tk.parentTaskId && tk.child?.wrapRequest?.state === 'requested') {
      const parent = await currentTask(s, tk.parentTaskId)
      if (!parent) return s.bad(c, t('父对话已经不存在'))
      const r = await s.finishChild(parent, id)
      // 只有两个分支真冲突时才给「用 AI 合并」：目录挡路（暂存区、未提交改动、换了分支）交给 AI 合并也没用，
      // 要用户先把原目录收拾好再点合并；r.info 是写给父对话 Agent 的，界面只说一行原因
      if (!r.ok) {
        const why = r.why ?? r.info.split('\n')[0]
        const error =
          r.kind === 'conflict' || !r.kind
            ? r.info
            : r.kind === 'error'
              ? t('没有合好：{why}', { why })
              : t('父对话的目录挡住了合并：{why}。处理后再点合并', { why })
        return c.json({ error, conflict: r.kind === 'conflict' }, 409)
      }
      return c.json({ task: await currentTask(s, id), into: tk.worktree!.baseBranch, overlap: [] })
    }
    const wt = tk.worktree!
    try {
      const { into, overlap, sides } = await mergeWorktree(
        project.path,
        wt,
        `Agent 面板：合并「${tk.title}」`,
        await worktreeHome(tk, project),
        true,
      )
      log.info('task', '合并了独立分支', { task: id, branch: wt.branch, into, overlap })
      // 合并等了好几步 git：取现在的那份再改，合的时候用户说的话、改的名不丢
      const base = (await readTask(s, id)) ?? tk
      // 计划里「合回」那一步办完了
      markWrapUp(base, 'merge', 'done', `已合回「${into}」`)
      // 同一个文件两边都改过时，git 可能自动合上、不报冲突：在对话里留一条，用户才知道要核对内容
      if (overlap.length) {
        const note =
          t(
            '这次合并里两边都改了这些文件：{list}。git 已经自动合并，但必须逐文件核对有没有盖掉对方的改动，把核对结论写进合并结论（对方为什么这么改见下面的提交记录）。',
            { list: overlap.join('、') },
          ) + (sides ? `\n\n${mergeSidesText(sides)}` : '')
        base.messages.push({
          id: randomUUID(),
          role: 'system',
          agentId: '',
          step: '',
          text: note,
          tools: [],
          at: new Date().toISOString(),
        })
      }
      const entry = s.live.get(id)
      if (entry) entry.rev++
      // 没有提醒也写一次：更新时间变了，父对话的子对话列表才不再用合并之前那份 git 结果写「未完成」（children-routes.ts）。
      // 提醒是合并后马上要看的：不走 400ms 的消息写盘节流，否则紧接着的刷新（和 e2e）读不到它
      await s.store.update(id, base, { now: true })
      // 面板停下、只剩合回的按做完算，父计划里等它的那一步对齐，排在它后面的子对话开始
      await afterBranchMerged(s, id, 'page')
      return c.json({ task: await currentTask(s, id), into, overlap, sides })
    } catch (e) {
      return c.json({ error: (e as Error).message, conflict: !!(e as { conflict?: boolean }).conflict }, 409)
    }
  })

  /**
   * 删到一半的独立分支（目录被占用、分支在别处检出着）当时合没合回：对话 id → 合回了没有。
   * 分支可能已经先删掉了，再点一次时查不出来，会把「丢弃」说成「已合并」。面板重启就忘掉，按那时查到的算
   */
  const halfDropped = new Map<string, boolean>()

  /** 删除独立分支：连目录和分支一起删；还没合并的改动就丢了（界面上先确认过） */
  s.routes.post('/:id/worktree/discard', async (c) => {
    const id = c.req.param('id')!
    if (busyWith(id)) return s.bad(c, t('对话正在执行，等这一轮结束后再删除独立分支'), 409)
    // 父对话正在合并这个子对话：先让它合完（或失败）再丢弃，否则两边同时动分支和工作目录
    if (s.merging.has(id)) return s.bad(c, t('父对话正在合并这个子对话，等结果出来再删除独立分支'), 409)
    const tk = await currentTask(s, id)
    if (!tk) return s.bad(c, t('任务不存在'), 404)
    if (!isolated(tk)) return s.bad(c, t('这个任务没有待处理的独立分支'))
    const project = await s.deps.projects.get(tk.projectId)
    if (!project) return s.bad(c, t('任务所属的项目已经不存在'))
    const wt = tk.worktree!
    const st = await worktreeStatus(project.path, wt).catch(() => null)
    const merged = halfDropped.get(id) ?? (!!st?.merged && !(await undoneGone(tk, st)))
    // 对话还停在等下一句：先结束这一轮，CLI 的工作目录马上就没了；下一轮按原目录开新会话
    const entry = s.live.get(id)
    if (entry) {
      if (!cancelWait(id)) s.stopTask(id, 'archive')
      await entry.done?.catch(() => {})
    }
    // 父对话测试（ADR 0018）：分支要丢了，父对话不再替它跑这些步骤——取消这一批，父对话目录里那条命令一起停掉，
    // 否则 testing / test-failed 的 hold 会让它永远标不了完成（评审 R4）
    const canceledTest = s.parentTests.cancel(id)
    if (canceledTest && tk.parentTaskId) s.background.stopOne(tk.parentTaskId, canceledTest)
    // 后台命令跑在这个目录里：先停掉并等进程退出，目录删掉后它的结果也没意义了
    await s.background.stop(id)
    // 没删干净就不能标「已删除」：界面上再也没有入口处理，目录和分支却还占着。原因交给用户，处理完再点一次接着删
    const left = await removeWorktree(project.path, wt, true).catch((e: Error) => e.message)
    if (left) {
      halfDropped.set(id, merged)
      log.warn('task', '删除独立分支没删干净', { task: id, dir: wt.path, branch: wt.branch, error: left })
      return s.bad(
        c,
        t('独立分支没删干净：{error}。先关掉占用它的程序，再删一次；也可以手动删掉目录 {dir} 和分支 {branch}', {
          error: left,
          dir: wt.path,
          branch: wt.branch,
        }),
        409,
      )
    }
    halfDropped.delete(id)
    const cur = (await readTask(s, id)) ?? tk
    // 分支丢弃后没有「合回」这一步了：收尾请求和父对话测试的状态一并清掉，按普通「没有分支可合」的路径收尾。
    // 四种状态里任何一个留着都会让后面某条收尾入口按旧状态说话（评审 R3 / R4）
    if (cur.child?.wrapRequest) setChild(cur, { wrapRequest: undefined })
    // 计划里的收尾步骤也要收口：它停在「已合回，等父对话跑测试」，不收的话 plan hold 会一直拦住完成（评审 R2）
    markWrapUp(cur, 'merge', 'done', '独立分支已删除，不需要合回')
    cur.worktree = { ...wt, state: merged ? 'merged' : 'discarded', note: merged ? wt.baseBranch : '' }
    const now = s.live.get(id)
    if (now) now.rev++
    return c.json(await s.store.update(id, cur))
  })

  /** 删除对话时，没合并的独立分支一起清掉（只在永久删除时调用，进回收站时目录还留着，见 enterTrash） */
  async function dropWorktree(tk: Task, repo?: string) {
    if (!isolated(tk)) return
    repo ??= (await s.deps.projects.get(tk.projectId))?.path
    if (repo) await removeWorktree(repo, tk.worktree!, true).catch(() => {})
    else await rm(tk.worktree!.path, { recursive: true, force: true }).catch(() => {})
  }

  return { dropWorktree, taskDir, worktreeHome }
}
