import { existsSync } from 'node:fs'
import { lstat } from 'node:fs/promises'
import path from 'node:path'
import type { TaskWorktree } from '../../shared/schema.ts'
import { t } from '../../shared/i18n.ts'
import { gitRun } from './git.ts'

/**
 * 独立分支在 git 里的实际情况：合没合回去、有几个没提交的文件。
 *
 * 删目录、删分支全靠这里把关，删了就找不回来，所以规矩只有一条：**git 没读出来就抛错**，
 * 不拿 0 顶替。以前 status / rev-list 报错、超时都当成 0，索引坏了或者 git 跑超时就会算成「已经合回」，
 * 子对话没提交的改动连目录一起被删。调用方拿到错误一律按「不知道」处理：目录留着，把原因告诉用户。
 */

/** 一次 git 最多等多久：大仓库冷缓存的 status 要几十秒 */
const GIT_TIMEOUT = 60_000

type GitResult = Awaited<ReturnType<typeof gitRun>>

/**
 * 在主仓库里跑 git 时显式指定 work-tree：.git/config 里的 core.worktree 可能被别的平台写成
 * /mnt/...（本机真实遇到过），不指定的话 rev-parse / rev-list 全部报 Invalid path。
 */
export const gitRepo = (repo: string, args: string[], timeoutMs = GIT_TIMEOUT) =>
  gitRun(repo, args, { workTree: repo, timeoutMs })

/** git 没读出来的原因，给用户看：超时、起不来、报错各说各的 */
function unreadable(cmd: string, r: GitResult, timeoutMs: number) {
  const why =
    r.killed === 'timeout'
      ? t('{n} 秒没有跑完', { n: Math.round(timeoutMs / 1000) })
      : r.spawnError || (r.stderr || r.stdout).trim().split('\n').slice(-2).join(' ') || `exit ${r.code}`
  return new Error(`git ${cmd}：${why}`)
}

/**
 * 分支在本地仓库里还在不在。只有 git 自己跑完、退出码是 1 才是「没有这个分支」；
 * 仓库读不了、超时都抛错，不能当成分支没了。超时要单独看 killed：Windows 上被 taskkill 结束的进程退出码也是 1
 */
export async function hasBranch(repo: string, branch: string, timeoutMs = GIT_TIMEOUT): Promise<boolean> {
  const r = await gitRepo(repo, ['rev-parse', '-q', '--verify', `refs/heads/${branch}`], timeoutMs)
  if (r.code === 0) return true
  if (r.code === 1 && !r.killed) return false
  throw unreadable('rev-parse', r, timeoutMs)
}

/** 目录里的 .git 没了（读不出来，比如没权限、被占用，不算） */
const noGitFile = (dir: string) =>
  lstat(path.join(dir, '.git')).then(
    () => false,
    (e: NodeJS.ErrnoException) => e.code === 'ENOENT',
  )

/** 查不出独立分支合没合回去时给用户的说法：没标完成、没删东西，接下来怎么办 */
export const statusUnknownText = (error: string) =>
  t(
    '查不出独立分支合没合回原分支（{error}）：目录和分支都留着，没有标完成。过一会儿再标记完成；一直查不出来时，先确认改动都合回去了，再删除独立分支',
    { error },
  )

/** 独立分支现在的情况：目录还在不在、比原分支多几个提交、有几个没提交的文件、是不是已经都合回原分支 */
export interface WorktreeStatus {
  exists: boolean
  /** 分支还在 */
  branch: boolean
  /** 原分支里还没有的提交数（目录停在分离 HEAD 时，只有它自己拿着的提交也算） */
  ahead: number
  /** 独立目录里没提交的文件数 */
  dirty: number
  /**
   * 改动都已经在原分支里了（没有改动也算）。
   * 判定的依据是 ahead 和 dirty，不是 task.worktree.state：分支被删掉之后 state 常常还停在 active
   * （手动删了分支、面板合并后清掉了目录），只看 state 会把「已合回原分支」显示成「未合并」
   */
  merged: boolean
  /** 目录停在分离 HEAD、上面有没进分支的提交时，停在哪个提交：直接合并分支会漏掉它们，见 looseText */
  loose?: string
}

/**
 * 目录停在分离 HEAD 时，上面有几个只有它自己拿着的提交：目录一删，这些提交就没人指着、迟早被 git 清掉。
 * known 是已经算过的分支和原分支；远端分支、标签上有的也不算（检出来看看别人的提交，不是这里做的活）
 */
export async function looseCommits(
  dir: string,
  sha: string,
  known: string[],
  timeoutMs = GIT_TIMEOUT,
): Promise<number> {
  const args = ['rev-list', '--count', sha, '--not', ...known, '--remotes', '--tags']
  const r = await gitRun(dir, args, { timeoutMs })
  const n = r.code === 0 ? Number(r.stdout.trim() || NaN) : NaN
  if (Number.isNaN(n)) throw unreadable('rev-list', r, timeoutMs)
  return n
}

/** 目录停在哪个提交上、不在任何分支上（分离 HEAD）；在分支上时返回空串，查不出来抛错 */
export async function detachedAt(dir: string, timeoutMs = GIT_TIMEOUT): Promise<string> {
  const on = await gitRun(dir, ['symbolic-ref', '-q', 'HEAD'], { timeoutMs })
  if (on.code === 0) return ''
  if (on.code !== 1 || on.killed) throw unreadable('symbolic-ref', on, timeoutMs)
  const at = await gitRun(dir, ['rev-parse', '--verify', 'HEAD'], { timeoutMs })
  if (at.code !== 0) throw unreadable('rev-parse', at, timeoutMs)
  return at.stdout.trim()
}

/** 目录停在分离 HEAD 时，没进分支的改动怎么收回来：给用户和 Agent 看的说法 */
export const looseText = (wt: Pick<TaskWorktree, 'path' | 'branch'>, sha: string) =>
  t(
    '独立目录现在不在分支「{branch}」上（分离的 HEAD，停在 {sha}），直接合并会漏掉这里的改动。先在 {dir} 里执行 git switch {branch}，再执行 git merge {sha} 把它们收进分支（变基做到一半的先做完；切换前又提交过的，换成新的提交号），然后重新合并',
    { branch: wt.branch, sha: sha.slice(0, 10), dir: wt.path },
  )

/** git 查不出来时抛错（错误里写着是哪一步、为什么），见文件开头 */
export async function worktreeStatus(repo: string, wt: TaskWorktree, timeoutMs = GIT_TIMEOUT): Promise<WorktreeStatus> {
  const exists = existsSync(wt.path)
  // 清扫时可能不知道分支名（记录没了、目录又停在分离 HEAD）：没有名字就没有分支可查
  const branch = !!wt.branch && (await hasBranch(repo, wt.branch, timeoutMs))
  let dirty = 0
  let detached = ''
  if (exists) {
    // 只读：status 默认会顺手刷新索引并加锁，子对话栏刷新时和 CLI 自己的 git add/commit 抢 index.lock。
    // 新文件要写明列出来：大仓库常配 status.showUntrackedFiles=no，照配置走的话子对话新建的文件一个都看不到，会当成干净删掉。
    // v2 加 --branch 顺带报出目录停在哪（# 开头的行），不用再起一次 git；不要它去数和上游差几个提交
    const args = ['--no-optional-locks', 'status', '--porcelain=v2', '--branch', '--no-ahead-behind']
    const st = await gitRun(wt.path, [...args, '--untracked-files=normal'], { timeoutMs })
    if (st.code === 0) {
      const lines = st.stdout.split('\n').filter((l) => l.trim())
      dirty = lines.filter((l) => !l.startsWith('# ')).length
      if (lines.includes('# branch.head (detached)'))
        detached = lines.find((l) => l.startsWith('# branch.oid '))?.slice('# branch.oid '.length) ?? ''
    }
    // 分支没了、目录里的 .git 也没了：上次判过「都合回了」、删到一半剩下的残留（Windows 上文件被占用时常见）。
    // 当成读不出来的话，用户等文件放开后再点完成会一直被拦住。
    // .git 还在只是指向的登记没了的不算残留（主仓库重新克隆过也是这样），里面可能还有没提交的改动
    else if (branch || !(await noGitFile(wt.path))) throw unreadable('status', st, timeoutMs)
  }
  // 分支已经不在了：没提交的改动就再也提交不了，剩下的只能按任务记录的状态判断。
  // active 还留着分支被删的残留（面板合并、submit_build 之后手动清理过），算改动已经进了原分支；
  // discarded 是用户主动丢弃，仍然算没合并。
  const lost = wt.state === 'discarded'
  if (!branch && !detached) return { exists, branch, ahead: 0, dirty, merged: !lost && dirty === 0 }
  // 不知道从哪开的（分离 HEAD）、或者开分支时的那个分支后来被删了：和项目目录现在的提交比
  const base = wt.baseBranch && (await hasBranch(repo, wt.baseBranch, timeoutMs)) ? wt.baseBranch : 'HEAD'
  let loose = 0
  if (detached) {
    // 目录里的 HEAD 是它自己的，项目目录的 HEAD 要先换成提交号
    const at = await gitRepo(
      repo,
      ['rev-parse', '--verify', base === 'HEAD' ? 'HEAD' : `refs/heads/${base}`],
      timeoutMs,
    )
    if (at.code !== 0) throw unreadable('rev-parse', at, timeoutMs)
    const known = [at.stdout.trim(), ...(branch ? [`refs/heads/${wt.branch}`] : [])]
    loose = await looseCommits(wt.path, detached, known, timeoutMs)
  }
  const extra = loose ? { loose: detached } : {}
  if (!branch) return { exists, branch, ahead: loose, dirty, merged: !lost && dirty + loose === 0, ...extra }
  const r = await gitRepo(repo, ['rev-list', '--count', `${base}..refs/heads/${wt.branch}`], timeoutMs)
  const n = r.code === 0 ? Number(r.stdout.trim() || NaN) : NaN
  if (Number.isNaN(n)) throw unreadable('rev-list', r, timeoutMs)
  const ahead = n + loose
  return { exists, branch, ahead, dirty, merged: ahead === 0 && dirty === 0, ...extra }
}
