import { lstat, mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { gitRun } from './git.ts'
import { gitRepo, hasBranch } from './worktree-status.ts'

/**
 * .git 断了的独立目录（主仓库挪走、重新克隆过，指向的登记不在了）能不能当残留删。
 *
 * 这种目录里 git 用不了，看不出有没有没提交的改动；而主仓库挪走时，里面往往正是子对话干到一半的活，
 * 删了就找不回来。所以不能见到断链就删：拿目录里的文件和项目现在的仓库逐个比，每一个都有存底才算残留，
 * 对不上、比不了都留着。
 */

const GIT_TIMEOUT = 60_000

/**
 * 独立目录的 .git 是不是确实断了：返回残留原因，没断（或判断不了）返回空串。
 * 只认两种：.git 文件里的 gitdir 指向的目录已经不在了；.git 根本不是 gitdir 链接也不是目录
 */
export async function brokenGitLink(dir: string): Promise<string> {
  const dotGit = path.join(dir, '.git')
  const st = await lstat(dotGit).catch(() => null)
  if (!st) return ''
  if (st.isDirectory()) return ''
  const text = await readFile(dotGit, 'utf8').catch(() => null)
  if (text === null) return ''
  const m = /^gitdir:\s*(.+)$/m.exec(text)
  if (!m) return '.git 不是有效的 worktree 链接（测试或手动残留）'
  const target = path.resolve(dir, m[1].trim())
  const alive = await lstat(target).catch((e: NodeJS.ErrnoException) => (e.code === 'ENOENT' ? null : 'unknown'))
  return alive === null ? '.git 指向的注册目录已经不在了（主仓库挪走或注册被清）' : ''
}

/** 装依赖就能重新生成的目录：node_modules 和它复制到一半的 .tmp- / .old- 副本 */
const isDeps = (name: string) => name === 'node_modules' || name.startsWith('node_modules.')

/** 目录里除了 .git 和依赖还有没有文件（删到一半的残留常常只剩空目录和 node_modules）；读不出来时抛错 */
async function hasFiles(dir: string, top = true): Promise<boolean> {
  for (const e of await readdir(dir, { withFileTypes: true })) {
    if (isDeps(e.name) || (top && e.name === '.git')) continue
    if (!e.isDirectory() || (await hasFiles(path.join(dir, e.name), false))) return true
  }
  return false
}

/** 任务记录里和独立分支有关的几样；没有记录时不传 */
export interface OrphanOwner {
  projectPath: string
  branch: string
  baseBranch: string
}

/**
 * 断了的独立目录为什么还不能删；返回空串表示确认过了：里面的文件项目仓库里都有，分支上也没有没合回的提交。
 * 判定口径和没断的目录一样（新文件算、被忽略的文件不算），见 worktree-status.ts
 */
export async function orphanHolds(dir: string, owner: OrphanOwner | null | undefined): Promise<string> {
  try {
    if (!(await hasFiles(dir))) return ''
    const repo = owner?.projectPath
    if (!owner || !repo) return '里面还有文件，找不到它原来的项目，分不清有没有没提交的改动'
    // 分支还在就和分支比（主仓库只是挪了位置）；分支没了（重新克隆过）就和原分支比：
    // 内容一样说明都已经在里面了
    const own = !!owner.branch && (await hasBranch(repo, owner.branch))
    const ref = own ? owner.branch : owner.baseBranch
    if (!ref || !(await hasBranch(repo, ref))) return '里面还有文件，项目仓库里没有它的分支，分不清有没有没提交的改动'
    if (own) {
      const base = owner.baseBranch && (await hasBranch(repo, owner.baseBranch)) ? owner.baseBranch : 'HEAD'
      const n = Number(await out(repo, ['rev-list', '--count', `${base}..refs/heads/${owner.branch}`]))
      if (n > 0) return `分支上还有 ${n} 个没合回原分支的提交`
    }
    const differ = await differing(repo, dir, `refs/heads/${ref}`)
    return differ ? `有 ${differ} 个文件和「${ref}」里的不一样，可能是没提交的改动` : ''
  } catch (e) {
    return `分不清里面有没有没提交的改动（${(e as Error).message}）`
  }
}

/** 主仓库里跑一条 git，退出码不为 0 抛错 */
async function out(repo: string, args: string[]) {
  const r = await gitRepo(repo, args)
  if (r.code !== 0) throw new Error(`git ${args[0]}：${(r.stderr || r.stdout).trim().split('\n').pop() || r.code}`)
  return r.stdout.trim()
}

/**
 * 目录里有几个文件和 ref 里的不一样（改过、新建、删掉）。
 * 目录自己的索引跟着登记一起没了：用一份临时索引装上 ref 的内容，再让 git 拿它和目录比
 */
async function differing(repo: string, dir: string, ref: string): Promise<number> {
  const gitDir = await out(repo, ['rev-parse', '--absolute-git-dir'])
  const tmp = await mkdtemp(path.join(tmpdir(), 'agent-panel-index-'))
  try {
    const run = async (args: string[]) => {
      const r = await gitRun(dir, ['--git-dir', gitDir, '--work-tree', dir, ...args], {
        env: { ...process.env, GIT_INDEX_FILE: path.join(tmp, 'index') },
        timeoutMs: GIT_TIMEOUT,
      })
      if (r.code !== 0) throw new Error(`git ${args[0]}：${(r.stderr || r.stdout).trim().split('\n').pop() || r.code}`)
      return r.stdout
    }
    await run(['read-tree', ref])
    const list = await run(['ls-files', '--modified', '--deleted', '--others', '--exclude-standard'])
    // 删掉的文件 --modified 和 --deleted 各列一次
    const names = new Set(list.split('\n').filter((l) => l && !isDeps(l.split('/')[0])))
    return names.size
  } finally {
    await rm(tmp, { recursive: true, force: true }).catch(() => {})
  }
}
