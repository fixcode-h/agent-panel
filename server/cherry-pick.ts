import { chmod, copyFile, mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { existsSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createHash } from 'node:crypto'
import type { Task } from '../shared/schema.ts'
import { gitRun } from './exec/git.ts'
import { isBinary, merge3 } from './exec/merge3.ts'
import { DATA_DIR } from './store.ts'
import { p4Runner, parseZtag, type P4Run } from './p4-split.ts'
import { detectVcs } from './vcs/detect.ts'
import { p4FileState, p4OpenChecked } from './vcs/p4-open-checked.ts'
import { p4Esc, p4Unesc } from './vcs/p4-path.ts'
import { ensureP4Config } from './vcs/p4-config-file.ts'
import { p4WorkspaceOf } from './vcs/p4-workspace.ts'
import { ownFiles, rel } from './own-changes.ts'
import { DEFAULT_ASSET_EXTS, isAssetPath } from '../shared/projects/cherry-pick-assets.ts'
import {
  filesWithMarkers,
  pickThrough,
  picking,
  resumePick,
  unmergedFiles,
  type PickLog,
  type PickStop,
} from './exec/cherry-pick-conflicts.ts'
import { staleCompiled, staleNote } from './exec/cherry-pick-compiled.ts'
import { askedOrAsk, type CherryPickRun, type PickBatch } from './exec/cherry-pick-asked.ts'
import { chooseTargets, pickEach, type CherryPickArgs, type PickResult } from './exec/cherry-pick-targets.ts'

/**
 * cherry-pick 到项目设置的目标（Git 分支 / P4 目标项目路径），由面板执行（用户 2026-10-31 定的强制要求）：
 * 只能搬这个对话自己做的改动。以前只在提示词里要求，Agent 常常按两条分支的差异去同步，
 * 把目标分支故意没有、但不是这次修改的内容也带过去。所以这里逐个核对：
 * - Git：只收这个对话开始之后的普通提交（不收合并提交），提交里的每个文件都必须是这个对话改过的
 * - P4：搬指定 changelist 自己的改动（不要求是这个对话改的，用户 2026-11-02 定的），pending 以打开前的 have 版本、
 *   已提交的以提交前一版为基准，三方合并进目标（只带这次改的那几处）；只在目标建 pending，永远不 submit
 * 有一项不合格整次都不做，写清是哪个提交 / 文件、为什么。
 * 有冲突的提交也要搬过去、不跳过（用户 2026-11-19 定的，取代 2026-11-03 的「冲突留给用户」）：
 * - 资源文件（按项目设置的扩展名清单，或内容是二进制）冲突时不解冲突，直接用搬过去的版本覆盖目标
 * - 代码这类文本文件冲突时交给 Agent 解：Git 停在那个提交上，Agent 解完用 resume 接着搬（exec/cherry-pick-conflicts.ts）；
 *   P4 把冲突标记写进目标文件（已经打开在 pending 里），Agent 就地解掉
 */

/** stopped：Git 停在代码冲突上等 Agent 解（多个目标时后面的先不搬） */
type Result = PickResult

/** changelist 编号（default 不行：里面可能混着别的改动） */
const CL_NUMBER = /^\d+$/

const git = (cwd: string, ...args: string[]) => gitRun(cwd, args, { timeoutMs: 60_000 })

export async function cherryPickGit(
  root: string,
  target: string,
  task: Pick<Task, 'messages' | 'changes' | 'createdAt'>,
  commits: string[],
  opts: GitPickOpts = {},
): Promise<Result> {
  const exts = opts.exts ?? DEFAULT_ASSET_EXTS
  if ((await git(root, 'rev-parse', '--verify', `refs/heads/${target}`)).code !== 0)
    return { ok: false, info: `本地没有分支「${target}」：请用户到项目设置里重新选 cherry-pick 目标。` }
  if (opts.resume) return resumeGit(root, target, exts)
  if (!commits.length)
    return { ok: false, info: 'commits 是空的：列出这个对话里你自己做的提交（git log 查到的哈希），按做的先后顺序。' }
  const checked = await checkCommits(root, target, task, commits)
  if ('info' in checked) return checked
  const picked = checked.picked
  // 目标分支正好在某个目录里检出：就在那里做（要求干净）；否则在数据目录里给这个仓库 + 分支开一个固定的工作目录检出，
  // 搬完删掉；停在文本冲突上时留着给 Agent 解（临时目录可能被系统清掉，所以不用 tmp）。不动当前目录
  const holder = await holderOf(root, target)
  let dir = holder ?? ''
  let own = false
  if (dir) {
    if ((await git(dir, 'status', '--porcelain', '--untracked-files=no')).stdout.trim())
      return {
        ok: false,
        ...((await picking(dir))
          ? {
              waiting: true,
              info: `目标分支「${target}」检出在 ${dir}，上次 cherry-pick 的冲突还没解完：解完冲突后用 resume: true 再调用 cherry_pick 接着搬。`,
            }
          : { info: `目标分支「${target}」检出在 ${dir}，那里有没提交的改动：请用户先处理掉再 cherry-pick。` }),
      }
  } else {
    dir = pickDir(root, target)
    if (await picking(dir).catch(() => false))
      return {
        ok: false,
        waiting: true,
        info: `上次 cherry-pick 到「${target}」的冲突还没解完（目录：${dir}）：解完冲突后用 resume: true 再调用 cherry_pick 接着搬。`,
      }
    await rm(dir, { recursive: true, force: true }).catch(() => {})
    await git(root, 'worktree', 'prune')
    await mkdir(path.dirname(dir), { recursive: true })
    const add = await git(root, 'worktree', 'add', dir, target)
    if (add.code !== 0) return { ok: false, info: `没能检出目标分支「${target}」：${add.stderr.trim()}` }
    own = true
  }
  const log: PickLog = { assets: [], empty: [] }
  const stop = await pickThrough(dir, await git(dir, 'cherry-pick', '-x', ...picked.map((p) => p.sha)), exts, log)
  const done = `已把 ${picked.length} 个提交 cherry-pick 到「${target}」`
  return finishGit(
    root,
    target,
    dir,
    own,
    stop,
    log,
    `${done}：\n${picked.map((p) => `- ${p.sha.slice(0, 9)} ${p.subject}`).join('\n')}`,
  )
}

/** Git 搬运的选项：exts 是按资源文件处理的扩展名（项目设置），resume 是解完文本冲突后接着搬 */
export interface GitPickOpts {
  exts?: readonly string[]
  resume?: boolean
}

/** 逐个核对要搬的提交（只能搬这个对话自己做的、只含这次修改的普通提交），有一个不合格整次都不做 */
async function checkCommits(
  root: string,
  target: string,
  task: Pick<Task, 'messages' | 'changes' | 'createdAt'>,
  commits: string[],
): Promise<Result | { picked: { sha: string; at: number; subject: string }[] }> {
  const mine = ownFiles(task, root)
  const since = Date.parse(task.createdAt) / 1000
  const bad: string[] = []
  const picked: { sha: string; at: number; subject: string }[] = []
  for (const c of commits.map((x) => x.trim()).filter(Boolean)) {
    const r = await git(root, 'rev-parse', '--verify', `${c}^{commit}`)
    if (r.code !== 0) {
      bad.push(`${c}：不是这个仓库里的提交`)
      continue
    }
    const sha = r.stdout.trim()
    const info = (await git(root, 'show', '-s', '--format=%P%n%ct%n%s', sha)).stdout.split('\n')
    if ((info[0] ?? '').trim().split(/\s+/).length > 1) {
      bad.push(`${sha.slice(0, 9)}：是合并提交，合并带进来的是别的分支的内容，不能搬`)
      continue
    }
    const at = Number(info[1])
    if (Number.isFinite(since) && at < since - 60) {
      bad.push(`${sha.slice(0, 9)}「${info[2]}」：在这个对话开始之前就提交了，不是这个对话做的`)
      continue
    }
    if ((await git(root, 'merge-base', '--is-ancestor', sha, `refs/heads/${target}`)).code === 0) {
      bad.push(`${sha.slice(0, 9)}「${info[2]}」：目标分支上已经有了`)
      continue
    }
    const files = (await git(root, 'diff-tree', '--no-commit-id', '--name-only', '-r', '--root', sha)).stdout
      .split('\n')
      .filter(Boolean)
    const foreign = files.filter((f) => !mine.has(f))
    if (foreign.length) {
      bad.push(
        `${sha.slice(0, 9)}「${info[2]}」：改了这个对话没改过的文件（${foreign.slice(0, 5).join('、')}${foreign.length > 5 ? ' 等' : ''}），不是只含这次修改的提交`,
      )
      continue
    }
    picked.push({ sha, at, subject: info[2] ?? '' })
  }
  if (bad.length)
    return {
      ok: false,
      info: `没有 cherry-pick（只能搬这个对话自己做的提交，有一个不合格整次都不做）：\n${bad.map((x) => `- ${x}`).join('\n')}\n只列这个对话里你自己做的、只含这次修改的提交再调用；需要的话先把这次的改动单独提交。`,
    }
  // 按提交时间排：先做的先搬，后面的提交才能接得上
  return { picked: picked.sort((a, b) => a.at - b.at) }
}

/** 目标分支检出在哪个目录（没检出时为空） */
async function holderOf(root: string, target: string) {
  const listed = (await git(root, 'worktree', 'list', '--porcelain')).stdout
  return listed
    .split('\n\n')
    .find((b) => b.split('\n').includes(`branch refs/heads/${target}`))
    ?.match(/^worktree (.+)$/m)?.[1]
}

/** 解完文本冲突后接着搬：冲突标记删干净了才记成已解决，再一路搬到底（中途的资源文件冲突照样直接覆盖） */
async function resumeGit(root: string, target: string, exts: readonly string[]): Promise<Result> {
  // 面板开的工作目录检出着目标分支，也会被当成 holder：按路径认出来，搬完照样删掉
  const mineDir = pickDir(root, target)
  const dir = (await holderOf(root, target)) ?? mineDir
  const own = samePath(dir, mineDir)
  if (!existsSync(dir) || !(await picking(dir)))
    return {
      ok: false,
      info: `「${target}」没有停在冲突上的 cherry-pick，不用 resume：要搬新的提交就写 commits 再调用。`,
    }
  const files = await unmergedFiles(dir)
  const left = await filesWithMarkers(dir, files)
  if (left.length)
    return {
      ok: false,
      waiting: true,
      info: `这些文件里还有冲突标记（<<<<<<< / >>>>>>>），没有接着搬：\n${left.map((f) => `- ${path.join(dir, f)}`).join('\n')}\n解完冲突、删掉标记后再用 resume: true 调用。`,
    }
  const log: PickLog = { assets: [], empty: [] }
  const stop = await resumePick(dir, files, exts, log)
  return finishGit(root, target, dir, own, stop, log, `已接着把剩下的提交 cherry-pick 到「${target}」`)
}

/** 这个目标有没有停在冲突上、等着 resume 的 cherry-pick（resume 没写 targets 时只接着搬这些） */
async function gitPickPending(root: string, target: string) {
  const dir = (await holderOf(root, target)) ?? pickDir(root, target)
  return existsSync(dir) && (await picking(dir).catch(() => false))
}

/** 搬运停下后的收尾和说明：搬完就删掉面板开的工作目录；停在文本冲突上时留着，告诉 Agent 去哪解、解完怎么接着搬 */
async function finishGit(
  root: string,
  target: string,
  dir: string,
  own: boolean,
  stop: PickStop,
  log: PickLog,
  done: string,
): Promise<Result> {
  const lines = (xs: string[]) => xs.map((x) => `- ${x}`).join('\n')
  const notes = [
    log.assets.length ? `这些资源文件有冲突，没有解冲突，直接用搬过去的版本覆盖了目标：\n${lines(log.assets)}` : '',
    log.empty.length ? `这些提交处理完冲突后和目标一样（目标里已经有了），没有生成新提交：${log.empty.join('、')}` : '',
  ].filter(Boolean)
  if (stop.kind === 'text')
    return {
      ok: true,
      stopped: true,
      info: [
        `cherry-pick 到「${target}」停在 ${stop.at.slice(0, 9) || '冲突的提交'} 上，有代码冲突要解决：`,
        `- 目录：${dir}`,
        `- 冲突文件：\n${lines(stop.files.map((f) => path.join(dir, f)))}`,
        ...notes,
        '去这个目录里把这些文件的冲突解掉：看清两边各改了什么，两边都要的都留着，删掉 <<<<<<< / ======= / >>>>>>> 标记（不要 git add，也不要自己跑 git cherry-pick），然后用 resume: true 再调用 cherry_pick 接着搬剩下的。实在判断不了怎么合的，把冲突的位置和两边的内容告诉用户，由用户决定。',
      ].join('\n'),
    }
  let info: Result
  if (stop.kind === 'error') {
    await git(dir, 'cherry-pick', '--abort')
    // 没有冲突文件就不是冲突（例如没配提交身份）：照实写 git 的报错，撤回，别说成冲突
    info = {
      ok: false,
      info: `cherry-pick 到「${target}」失败，已撤回、目标分支没动：${stop.stderr.trim().slice(0, 400)}。把报错告诉用户。`,
    }
  } else {
    const head = (await git(dir, 'rev-parse', '--short', 'HEAD')).stdout.trim()
    info = { ok: true, info: [`${done}\n现在是 ${head}，没有推送。`, ...notes].join('\n') }
  }
  if (own) {
    await git(root, 'worktree', 'remove', '--force', dir)
    await rm(dir, { recursive: true, force: true }).catch(() => {})
  }
  return info
}

/** 两个路径是不是同一个目录（git 列出的路径可能是解析过符号链接的） */
function samePath(a: string, b: string) {
  const real = (p: string) => {
    try {
      return realpathSync(p)
    } catch {
      return path.resolve(p)
    }
  }
  return real(a) === real(b)
}

/** 目标分支没在哪里检出时，面板为它开的工作目录：按仓库和分支固定下来，有冲突时用户知道去哪解决 */
function pickDir(root: string, target: string) {
  const id = createHash('sha1')
    .update(`${path.resolve(root)}\n${target}`)
    .digest('hex')
    .slice(0, 10)
  const name = `${path.basename(root)}-${target.replace(/[^\w.-]+/g, '-')}`.slice(0, 60)
  return path.join(DATA_DIR, 'cherry-pick', `${name}-${id}`)
}

/**
 * 已提交的 changelist 里集成类的动作按内容变化归类：integrate 是改了内容，branch / move/add 是多出一个文件，
 * move/delete 是少了一个文件。比较的都是这个 changelist 提交前后两版，搬过去的只是这一次的变化
 */
const ACTION_AS: Record<string, string> = {
  integrate: 'edit',
  branch: 'add',
  'move/add': 'add',
  'move/delete': 'delete',
}

/**
 * depot 路径 → 项目里的相对路径。先按当前工作区的映射（p4 where）找；找不到时多半是这个 changelist
 * 提交在别的 stream 上（例如子流的提交要搬回父流），当前工作区没映射那条流：
 * 按 stream 的层级换算——同一个 depot 里各条流的根目录层数一样，去掉流根、再去掉项目在流里的子目录，
 * 剩下的就是项目里的相对路径（两条流的目录结构是一样的，目标也按这个相对路径找文件）
 */
function streamMapper(root: string, src: P4Run) {
  let layout: Promise<{ depth: number; sub: string } | null> | undefined
  const readLayout = async () => {
    const stream = parseZtag((await src(['-ztag', 'client', '-o'])).out)[0]?.Stream ?? ''
    const proj = parseZtag((await src(['-ztag', 'where', path.join(p4Esc(root), '...')])).out)[0]?.depotFile ?? ''
    if (!stream || !proj.startsWith(`${stream}/`)) return null
    // 项目在流里的子目录：//depot/Dev/Game/... → /Game；项目就是流根时是空串
    const sub = proj.slice(stream.length).replace(/\/\.\.\.$/, '')
    return { depth: stream.split('/').length, sub }
  }
  return async (depot: string) => {
    const where = parseZtag((await src(['-ztag', 'where', depot])).out)[0]
    const local = where?.path ?? ''
    const r = local ? rel(root, local) : ''
    if (r) return { local, rel: r }
    const l = await (layout ??= readLayout())
    if (!l) return { local: '', rel: '' }
    const rest = `/${depot.split('/').slice(l.depth).join('/')}`
    if (l.sub && !rest.startsWith(`${l.sub}/`)) return { local: '', rel: '' }
    const p = p4Unesc(rest.slice(l.sub.length + 1))
    return { local: '', rel: p }
  }
}

/** 要搬的一个文件：base 是改之前的版本，mine 是改完的内容（pending 是本地文件，已提交的是打印出来的那一版） */
type P4File = { rel: string; action: string; depot: string; base: string; mine: string }

/**
 * 已提交的 changelist 用 describe 列出来的文件：depotFile0 / action0 / rev0…（同一条记录里按序号排）。
 * 编辑的基准是提交前一版（rev-1），改完的是提交的那一版（rev）
 */
function describedFiles(rec: Record<string, string>) {
  const out: { depot: string; action: string; rev: number }[] = []
  for (let i = 0; `depotFile${i}` in rec; i++)
    out.push({ depot: rec[`depotFile${i}`], action: rec[`action${i}`] ?? '', rev: Number(rec[`rev${i}`]) })
  return out
}

const UNSYNCED_DIFFERS =
  '目标工作区没同步过这个文件（P4 里没有 have 记录），本地文件和库里最新版也对不上，分不清该以哪个为准，没搬；让用户先在目标工作区 p4 sync 或 reconcile 这个文件再搬'

/**
 * 目标里这个文件在库里有、工作区却没同步过（not on client：重建过 client、手动拷过文件）时，p4 edit 会被拒，
 * 本地文件也不一定是库里的哪一版。这时取库里最新版到 out 当「目标」来合，返回它和版本号；正常同步过的返回 null。
 * 取不出来时返回原因
 */
async function unsyncedHead(dst: P4Run, file: string, out: string) {
  const st = await p4FileState(dst, file)
  if (st.action || st.haveRev || !st.headRev) return null
  const got = await dst(['print', '-q', '-o', out, `${p4Esc(file)}#${st.headRev}`])
  if (!got.ok || !existsSync(out))
    return `目标工作区没同步过这个文件，也读不出库里的最新版（${got.err || 'p4 print 没有输出'}）`
  return { file: out, rev: st.headRev }
}

/**
 * 三方合并 theirs（目标里现在的内容）写到 out：面板自己合（server/exec/merge3.ts），不借 git——P4 项目里不该跑 git，
 * 二进制文件（.uasset 等）也没法按行合。只有一边改过时直接取改过的那边；两边都改过（冲突）时
 * 资源文件和二进制不写冲突标记（会把文件写坏），直接用这次的版本覆盖，返回 overwrite（用户 2026-11-19 定）
 */
async function mergeOrOverwrite(theirs: string, out: string, base: string, mine: string, asset: boolean) {
  const r = merge3(await readFile(theirs), await readFile(base), await readFile(mine))
  const overwrite = r.kind === 'binary' || (asset && r.kind === 'conflict')
  await writeFile(out, overwrite ? await readFile(mine) : r.out)
  return overwrite ? 'overwrite' : r.kind
}

/**
 * 把搬好的内容写进目标，写不进去返回原因（目录没权限、文件被占用）：前面几个文件已经搬过去了，一个写不进不能让整次只剩一句报错。
 * p4 print 取出来的文件是只读的，copyFile 会连只读一起带过去，搬完就改不动了：
 * 已经有的按内容写、属性不动；新加的带上可执行位，是只读的再放开写
 */
async function putContent(from: string, to: string): Promise<string> {
  try {
    if (existsSync(to)) {
      await writeFile(to, await readFile(from))
      return ''
    }
    await mkdir(path.dirname(to), { recursive: true })
    await copyFile(from, to)
    const { mode } = await stat(from)
    if (!(mode & 0o200)) await chmod(to, mode | 0o200)
    return ''
  } catch (e) {
    return `写不进去（${(e as Error).message}）`
  }
}

export async function cherryPickP4(
  root: string,
  target: string,
  _task: Pick<Task, 'messages' | 'changes'>,
  changelist: string,
  p4: (cwd: string) => P4Run,
  exts: readonly string[] = DEFAULT_ASSET_EXTS,
): Promise<Result> {
  const cl = changelist.trim()
  if (!CL_NUMBER.test(cl))
    return {
      ok: false,
      info: 'changelist 要写这次改动所在的 changelist 编号：还没提交的 pending（default 里可能混着别的改动，先用 p4_split_changelists 分出来），或者已经 submit 的那个。',
    }
  if (!existsSync(target)) return { ok: false, info: `目标项目路径不存在：${target}。请用户到项目设置里重新填。` }
  // 两边各自认工作区：目标目录常常没有 p4config.txt（p4 会拿机器名当工作区名），按根目录找到对应的那个。
  // 来源认不出来时照原样跑：它是项目自己的目录，读不出 changelist 时下面会报 p4 的原话
  const from = await p4WorkspaceOf(root, p4)
  const src = 'error' in from ? p4(root) : from.run
  const to = await p4WorkspaceOf(target, p4, root)
  if ('error' in to) return { ok: false, info: `没有 cherry-pick，目标没动：${to.error}` }
  // 没有 p4config.txt 的替用户建好（用户 2026-12-23）：以后谁在那里直接跑 p4 都认得出工作区
  const config = await ensureP4Config(to, target, p4(target))
  const r = await pickChangelist(root, to.dir, cl, src, to.run, exts)
  return config ? { ...r, info: `${r.info}\n${config}` } : r
}

/** 两边的工作区都认好以后搬一个 changelist：src / dst 分别在来源、目标的工作区里跑 p4 */
async function pickChangelist(
  root: string,
  target: string,
  cl: string,
  src: P4Run,
  dst: P4Run,
  exts: readonly string[],
): Promise<Result> {
  // 先看这个 changelist 是 pending 还是已经 submit：已提交的没有打开的文件，要按提交时的版本取改动
  const head = parseZtag((await src(['-ztag', 'describe', '-s', cl])).out)[0]
  const submitted = head?.status === 'submitted'
  const srcDesc = head?.desc?.trim()
  const listed: { depot: string; action: string; rev?: number }[] = []
  if (submitted) listed.push(...describedFiles(head))
  else {
    const opened = await src(['-ztag', 'opened', '-c', cl])
    if (!opened.ok) return { ok: false, info: `读不出 changelist ${cl}：${opened.err}` }
    listed.push(
      ...parseZtag(opened.out)
        .filter((r) => r.depotFile)
        .map((r) => ({ depot: r.depotFile, action: r.action })),
    )
  }
  if (!listed.length)
    return {
      ok: false,
      info: submitted ? `已提交的 changelist ${cl} 里没有文件。` : `changelist ${cl} 里没有打开的文件。`,
    }
  // 不要求是这个对话改的（用户 2026-11-02 定的：P4 只守「不自己 submit」这一条）：
  // 搬的只是这个 changelist 自己的改动（pending 是打开前到现在、已提交的是提交前后两版之差），
  // 不会带上两条流本来就不同的内容；用户常在 P4V 里提交后让 Agent 搬
  const toRel = streamMapper(root, src)
  const bad: string[] = []
  const picked: (Omit<P4File, 'base' | 'mine'> & { local: string; rev?: number })[] = []
  for (const r of listed) {
    const { local, rel: p } = await toRel(r.depot)
    const action = ACTION_AS[r.action] ?? r.action
    if (!p) bad.push(`${r.depot}：不在项目目录里（对应不到这个项目的目录）`)
    else if (!['edit', 'add', 'delete'].includes(action)) bad.push(`${p}：动作是 ${r.action}，面板只搬编辑、新增、删除`)
    else picked.push({ rel: p, action, local, depot: r.depot, rev: r.rev })
  }
  if (bad.length)
    return {
      ok: false,
      info: `没有 cherry-pick（有一个文件搬不了整次都不做）：\n${bad.map((x) => `- ${x}`).join('\n')}\n把情况告诉用户，由用户决定怎么处理。`,
    }
  // 编辑的文件做三方合并：基准是改之前的版本（pending 是打开前的 have，已提交的是提交前一版），
  // 「我们」是这次改完的，合进目标里的同一个文件。只把这段改动带过去，目标分支本来就不同的地方（哪怕紧挨着改动）
  // 原样保留；真正撞在一起才算冲突。全部先在临时目录里合好，有一个合不上整次都不动目标
  const work = await mkdtemp(path.join(tmpdir(), 'ap-pick-'))
  try {
    const fail: string[] = []
    /** 取一个版本到临时目录：读不出来时记进 fail，返回空 */
    const fetchRev = async (spec: string, file: string, what: string, f: { rel: string }) => {
      const got = await src(['print', '-q', '-o', file, spec])
      if (got.ok && existsSync(file)) return file
      fail.push(`${f.rel}：读不出${what}（${got.err || 'p4 print 没有输出'}）`)
      return ''
    }
    const files: P4File[] = []
    for (const [i, f] of picked.entries()) {
      // 改完的内容：pending 就是本地文件；已提交的取提交的那一版（本地可能已经又改过了）
      // 删除的不需要内容；别的流上提交的文件本地没有对应路径，所以删除不看 local
      if (f.action === 'delete') {
        files.push({ rel: f.rel, action: f.action, depot: f.depot, base: '', mine: '' })
        continue
      }
      const mineFile = !submitted
        ? f.local
        : await fetchRev(`${f.depot}#${f.rev}`, path.join(work, `${i}.mine`), `提交的版本 #${f.rev}`, f)
      if (!mineFile) continue
      let base = ''
      if (f.action === 'edit') {
        const spec = submitted ? `${f.depot}#${(f.rev ?? 1) - 1}` : `${f.depot}#have`
        base = await fetchRev(spec, path.join(work, `${i}.base`), submitted ? '提交前的版本' : '打开前的版本', f)
        if (!base) continue
      }
      files.push({ rel: f.rel, action: f.action, depot: f.depot, base, mine: mineFile })
    }
    // 合不上的也搬过去、不跳过（用户 2026-11-19 定）：资源文件直接用这次的版本覆盖目标，
    // 文本文件把冲突标记写进目标文件，交给 Agent 就地解；只有根本搬不了的（读不出版本）才跳过并写明
    // keep：目标工作区没同步过这个文件（not on client），打开前要先 sync -k 记成同步到的版本
    const merged: { rel: string; file: string; conflict: boolean; keep?: number }[] = []
    /** 资源文件冲突时直接用这次的版本覆盖了目标的 */
    const overwritten: string[] = []
    const merge = (theirs: string, out: string, base: string, mine: string, rel: string) =>
      mergeOrOverwrite(theirs, out, base, mine, isAssetPath(rel, exts))
    /** 目标里已经和这次改完一样的文件：不打开、不算搬过 */
    const already: string[] = []
    const sameAs = async (a: string, b: string) => (await readFile(a)).equals(await readFile(b))
    // 新增的文件（还有目标里没有的资源文件）：目标里已经有同名的以空文件为基准合并，两边的内容都留着、标成冲突
    const adds: { rel: string; file: string; conflict: boolean; exists: boolean }[] = []
    for (const [i, f] of files.filter((x) => x.action === 'edit').entries()) {
      const there = path.join(target, f.rel)
      // 打开了但没改（和改之前一样）：不是这次的修改，不搬
      if ((await readFile(f.base)).equals(await readFile(f.mine))) continue
      if (!existsSync(there)) {
        // 资源文件整个就是这次的内容，目标里没有就整份搬过去；文本文件整份搬会带上这次以外的内容
        if (isAssetPath(f.rel, exts) || isBinary(await readFile(f.mine))) {
          adds.push({ rel: f.rel, file: f.mine, conflict: false, exists: false })
          overwritten.push(f.rel)
        } else fail.push(`${f.rel}：目标里没有这个文件，跳过（整个文件搬过去会带上这次以外的内容）`)
        continue
      }
      const theirs = path.join(work, `${i}.target`)
      const unsynced = await unsyncedHead(dst, there, path.join(work, `${i}.head`))
      if (typeof unsynced === 'string') {
        fail.push(`${f.rel}：${unsynced}`)
        continue
      }
      const r = await merge(unsynced?.file ?? there, theirs, f.base, f.mine, f.rel)
      if (unsynced) {
        // 没同步过的文件按库里最新版合：本地文件只认两种——就是那一版（没动过），或者已经是合完的样子
        // （以前 p4 edit 被拒却当成搬好了，内容写进了本地、没进 changelist）；别的情况分不清该以谁为准
        const local = !(await sameAs(there, unsynced.file)) && !(await sameAs(there, theirs))
        if (local) fail.push(`${f.rel}：${UNSYNCED_DIFFERS}`)
        else if (await sameAs(theirs, unsynced.file)) already.push(f.rel)
        else {
          if (r === 'overwrite') overwritten.push(f.rel)
          merged.push({ rel: f.rel, file: theirs, conflict: r === 'conflict', keep: unsynced.rev })
        }
        continue
      }
      // 合完和目标一模一样：目标里已经有这次的改动，不用打开
      if (await sameAs(theirs, there)) already.push(f.rel)
      else {
        if (r === 'overwrite') overwritten.push(f.rel)
        // 结果写回在临时副本里：按字节读回来，换行符、结尾换行都和合并结果一致
        merged.push({ rel: f.rel, file: theirs, conflict: r === 'conflict' })
      }
    }
    for (const [i, f] of files.filter((x) => x.action === 'add').entries()) {
      const there = path.join(target, f.rel)
      if (!existsSync(there)) {
        adds.push({ rel: f.rel, file: f.mine, conflict: false, exists: false })
        continue
      }
      const theirs = path.join(work, `${i}.add-target`)
      const empty = path.join(work, `${i}.empty`)
      await writeFile(empty, '')
      const r = await merge(there, theirs, empty, f.mine, f.rel)
      if (await sameAs(theirs, there)) already.push(f.rel)
      else {
        if (r === 'overwrite') overwritten.push(f.rel)
        adds.push({ rel: f.rel, file: theirs, conflict: r === 'conflict', exists: true })
      }
    }
    if (!merged.length && !adds.length && !files.some((x) => x.action === 'delete'))
      return {
        ok: !fail.length,
        info: !fail.length
          ? !already.length
            ? `changelist ${cl} 里的文件都没有实际改动，没有要搬的，目标没动。`
            : `目标里已经有这次的改动，没有要搬的，目标没动：\n${already.map((x) => `- ${x}`).join('\n')}`
          : `没有 cherry-pick，目标没动：\n${[...fail, ...already.map((x) => `${x}：目标里已经是这样`)].map((x) => `- ${x}`).join('\n')}\n把情况告诉用户，由用户决定怎么处理，不要改用整文件覆盖或按目录差异同步。`,
      }
    // 新 changelist 沿用来源的描述（按 P4 的规则只建 pending、不 submit），末尾注明从哪个 changelist 搬来。
    // 表单直接从 Node 写进 p4 的标准输入（UTF-8），不经 shell 管道，中文描述不会变成 ???（见 p4.md）
    const desc = `${srcDesc || '改动'}（cherry-pick 自 ${cl}）`
    const made = await dst(['change', '-i'], `Change: new\n\nDescription:\n\t${desc}\n`)
    const num = /Change (\d+) created/.exec(made.out)?.[1]
    if (!num) return { ok: false, info: `没能在目标工作区建 changelist：${made.err || made.out}` }
    const done: string[] = []
    /** 真的搬过去了的（相对路径） */
    const moved: string[] = []
    const errs: string[] = []
    const conflicts: string[] = []
    /** 打开了却没写进去的：再搬一次会被「已经打开在别的 changelist」挡住，先说清怎么办 */
    const leftOpen = `；它已经打开在 changelist ${num} 里，原因解决以后先在目标工作区 revert 它，再搬一次`
    for (const m of merged) {
      const abs = path.join(target, m.rel)
      const e = await p4OpenChecked(dst, 'edit', num, abs, m.keep)
      if (e) {
        errs.push(`${m.rel}：${e}`)
        continue
      }
      const bad = await putContent(m.file, abs)
      if (bad) {
        errs.push(`${m.rel}：${bad}${leftOpen}`)
        continue
      }
      moved.push(m.rel)
      done.push(`${m.rel}（编辑${m.conflict ? '，有冲突' : ''}）`)
      if (m.conflict) conflicts.push(m.rel)
    }
    for (const f of adds) {
      const abs = path.join(target, f.rel)
      // 目标里本来就有（受版本管理）的要先 edit 才能写
      const open = f.exists ? await p4OpenChecked(dst, 'edit', num, abs) : ''
      if (open) {
        errs.push(`${f.rel}：${open}`)
        continue
      }
      const bad = await putContent(f.file, abs)
      const a = bad ? bad + (f.exists ? leftOpen : '') : f.exists ? '' : await p4OpenChecked(dst, 'add', num, abs)
      if (a) errs.push(`${f.rel}：${a}`)
      else {
        moved.push(f.rel)
        done.push(`${f.rel}（${f.exists ? '新增，目标里已有同名文件' : '新增'}${f.conflict ? '，有冲突' : ''}）`)
        if (f.conflict) conflicts.push(f.rel)
      }
    }
    for (const f of files.filter((x) => x.action === 'delete')) {
      const d = await p4OpenChecked(dst, 'delete', num, path.join(target, f.rel))
      if (d) errs.push(`${f.rel}：${d}`)
      else done.push(`${f.rel}（删除）`)
    }
    const lines = (xs: string[]) => xs.map((x) => `- ${x}`).join('\n')
    // 一个都没搬成时把刚建的空 changelist 删掉，不在目标里留一个空壳让人以为搬过了
    const dropped = !done.length && (await dst(['change', '-d', num])).ok
    const sources = new Map(files.filter((x) => x.action !== 'delete').map((x) => [x.rel, x.mine]))
    // 打不开、没写进目标的不能说「覆盖了」
    const covered = overwritten.filter((x) => moved.includes(x))
    return {
      ok: done.length > 0,
      partial: !!(conflicts.length || fail.length || errs.length),
      info: [
        done.length
          ? `已${submitted ? `把已提交的 changelist ${cl} ` : ''}在目标工作区的 changelist ${num} 里搬好 ${done.length} 个文件：\n${lines(done)}`
          : '',
        covered.length
          ? `其中 ${covered.length} 个资源文件和目标冲突，没有解冲突，直接用这次的版本覆盖了目标：\n${lines(covered)}`
          : '',
        conflicts.length
          ? `其中 ${conflicts.length} 个代码文件有冲突，冲突标记（<<<<<<< target / >>>>>>> mine）已经写在目标文件里（已打开在 changelist ${num}）：\n${lines(conflicts.map((c) => path.join(target, c)))}`
          : '',
        staleNote(await staleCompiled(target, moved, sources)),
        already.length ? `${already.length} 个目标里已经是这样，不用搬：\n${lines(already)}` : '',
        fail.length ? `跳过 ${fail.length} 个：\n${lines(fail)}` : '',
        errs.length
          ? `有 ${errs.length} 个没搬成：\n${lines(errs)}${dropped ? `\n一个都没搬成，刚建的空 changelist ${num} 已经删掉。` : ''}`
          : '',
        conflicts.length
          ? '没有 submit。去这些目标文件里把冲突解掉：看清两边各改了什么，两边都要的都留着，删掉 <<<<<<< / ======= / >>>>>>> 标记；实在判断不了怎么合的，把冲突的位置和两边的内容告诉用户，由用户决定。'
          : '没有 submit。',
      ]
        .filter(Boolean)
        .join('\n'),
    }
  } finally {
    await rm(work, { recursive: true, force: true }).catch(() => {})
  }
}

/**
 * 这一批是什么：授权卡上给用户看，也按它记「用户要求过搬这一批」。
 * 提交按解析出来的完整哈希记：Agent 写 HEAD、分支名时，按原文记会把以后的新提交也当成要求过的。
 * 编号、提交写错了返回 null：那一次整个不会做，不拿去问用户
 */
async function batchOf(vcs: 'git' | 'p4', dir: string, input: CherryPickArgs): Promise<PickBatch | null> {
  if (vcs === 'p4') {
    const id = (input.changelist ?? '').trim()
    if (!CL_NUMBER.test(id)) return null
    const desc = parseZtag((await p4Runner(dir)(['-ztag', 'describe', '-s', id])).out)[0]?.desc?.trim() ?? ''
    return { ids: [`cl:${id}`], what: `changelist ${id}${desc ? `：${desc}` : ''}` }
  }
  const commits = (input.commits ?? []).map((c) => c.trim()).filter(Boolean)
  const found = await Promise.all(commits.map((c) => git(dir, 'show', '-s', '--format=%H%n%h %s', `${c}^{commit}`)))
  if (!found.length || found.some((r) => r.code !== 0)) return null
  const rows = found.map((r) => r.stdout.trim().split('\n'))
  return { ids: rows.map((x) => x[0]!), what: rows.map((x) => x[1] ?? x[0]).join('\n') }
}

/**
 * 给这一轮的对话接上 cherry_pick：按项目目录的版本管理选 Git / P4，两种都不是时不给工具。
 * dir 是对话的工作目录（独立分支时是 worktree，提交和改过的文件都按它算）；task 取现值，工具调用时读最新的消息。
 * 目标列表和资源文件清单都在调用时现读项目设置：改了设置下一次搬就按新的。
 * 用户没要求过这一批时由 ask 弹授权卡问（exec/cherry-pick-asked.ts）
 */
export async function cherryPickFor(
  dir: string,
  projectPath: string,
  targetsNow: () => Promise<string[]>,
  task: () => Task,
  exts: () => Promise<readonly string[]> = async () => DEFAULT_ASSET_EXTS,
): Promise<CherryPickRun | undefined> {
  const vcs = (await detectVcs(projectPath).catch(() => null))?.vcs
  if (vcs !== 'git' && vcs !== 'p4') return undefined
  return async (input, ask): Promise<Result> => {
    const all = await targetsNow()
    if (!all.length) return { ok: false, info: '这个项目没有设置 cherry-pick 目标，请用户到项目设置里设。' }
    const chosen = chooseTargets(all, input.targets)
    if ('info' in chosen) return { ok: false, info: chosen.info }
    let targets = chosen.targets
    // 接着搬没写 targets：只接着搬停在冲突上的那几个，别的目标没有要 resume 的
    if (vcs === 'git' && input.resume && !input.targets?.length && targets.length > 1) {
      const pending = []
      for (const t of targets) if (await gitPickPending(dir, t)) pending.push(t)
      if (!pending.length)
        return { ok: false, info: '没有停在冲突上的 cherry-pick，不用 resume：要搬新的提交就写 commits 再调用。' }
      targets = pending
    }
    // 接着搬是用户已经要求过、停在半路的那次，不再问
    const batch = vcs === 'git' && input.resume ? null : await batchOf(vcs, dir, input)
    let note = ''
    if (batch) {
      const g = await askedOrAsk(task(), all, targets, batch, ask)
      if (!g.ok) return g
      note = g.info
    }
    const list = await exts()
    const r = await pickEach(targets, (target) =>
      vcs === 'git'
        ? cherryPickGit(dir, target, task(), input.commits ?? [], { exts: list, resume: input.resume })
        : cherryPickP4(dir, target, task(), input.changelist ?? '', p4Runner, list),
    )
    return note ? { ...r, info: `${note}\n${r.info}` } : r
  }
}
