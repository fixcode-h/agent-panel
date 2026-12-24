import { execFile, spawnSync } from 'node:child_process'
import { copyFile, mkdir, mkdtemp, readFile, rm, stat, unlink, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import type { FileChange } from '../../shared/schema.ts'
import { capture } from './process.ts'
import { t } from '../../shared/i18n.ts'
import { lines } from './parsers.ts'

/*
 * 面板里所有 git 调用的唯一入口（scripts/rules-check.mjs 第 21 条拦别处直接起 git）。
 * 以前各文件自己包一份，参数不一致：没带 core.quotepath=off 的那几处，中文文件名会被 git 写成
 * "\346\226\207…"，拿去和文件列表比、再当路径传回 git 都对不上。这里统一：
 * - 固定带 core.quotepath=off、windowsHide（不弹黑框）、超时；
 * - 可选显式 work-tree：.git/config 的 core.worktree 被别的平台写成 /mnt/... 时（本机真实遇到过），
 *   不指定的话 rev-parse / rev-list 全部报 Invalid path。
 * 四种形状按调用方要什么选：按行收文本（gitRun）、二进制原样（gitRaw）、失败抛错（gitExec）、同步（gitSync）。
 */
export interface GitOpts {
  env?: NodeJS.ProcessEnv
  timeoutMs?: number
  /** 显式指定 work-tree（见上） */
  workTree?: string
  /** gitRaw / gitExec / gitSync 的输出上限 */
  maxBuffer?: number
  /** gitRaw：写进 git 标准输入的内容（git lfs smudge 从标准输入读指针文件） */
  input?: Buffer
}

/** 拼出完整参数：-c core.quotepath=off、--work-tree 都要放在子命令前面 */
export const gitArgs = (args: string[], workTree?: string) => [
  '-c',
  'core.quotepath=off',
  ...(workTree ? ['--work-tree', workTree] : []),
  ...args,
]

/** 按行收输出，退出码不为 0 也不抛（看 code）；默认 8 秒超时 */
export const gitRun = (cwd: string, args: string[], o: GitOpts = {}) =>
  capture('git', gitArgs(args, o.workTree), cwd, o.env ?? process.env, o.timeoutMs ?? 8000)

/** 二进制安全地跑一次 git：cat-file、merge-file 的输出不能按行拆；不抛，看 code */
export function gitRaw(cwd: string, args: string[], o: GitOpts = {}) {
  return new Promise<{ code: number; stdout: Buffer; stderr: string }>((resolve) => {
    const child = execFile(
      'git',
      gitArgs(args, o.workTree),
      {
        cwd,
        env: o.env ?? process.env,
        encoding: 'buffer',
        maxBuffer: o.maxBuffer ?? 256 * 1024 * 1024,
        windowsHide: true,
        timeout: o.timeoutMs ?? 60_000,
      },
      (err, stdout, stderr) => {
        const code = err ? (typeof err.code === 'number' ? err.code : -1) : 0
        resolve({ code, stdout: stdout ?? Buffer.alloc(0), stderr: stderr?.toString() ?? '' })
      },
    )
    // git 先退出（参数错、仓库不对）时写 stdin 会报 EPIPE / write EOF：结果按退出码算，别让它冒成未处理的异常
    child.stdin?.on('error', () => {})
    if (o.input) child.stdin?.end(o.input)
  })
}

/**
 * 文本原样返回（不按行拆，补丁里的 CRLF 不丢），退出码不为 0 时抛错；
 * 错误对象上带 stdout / stderr（和 promisify(execFile) 一样），diff --no-index 有差异退出码是 1，调用方从错误里取输出
 */
export function gitExec(cwd: string, args: string[], o: GitOpts = {}) {
  return new Promise<{ stdout: string; stderr: string }>((resolve, reject) => {
    execFile(
      'git',
      gitArgs(args, o.workTree),
      {
        cwd,
        env: o.env ?? process.env,
        encoding: 'utf8',
        maxBuffer: o.maxBuffer ?? 4 << 20,
        windowsHide: true,
        timeout: o.timeoutMs ?? 30_000,
      },
      (err, stdout, stderr) => {
        if (err) reject(Object.assign(err, { stdout, stderr }))
        else resolve({ stdout, stderr })
      },
    )
  })
}

/** 同步跑一条 git（交报告时现取版本信息这类不能等异步的地方）；跑不起来（没装 git、目录不在）返回 undefined */
export function gitSync(cwd: string, args: string[], o: GitOpts = {}) {
  const r = spawnSync('git', gitArgs(args, o.workTree), {
    cwd,
    env: o.env ?? process.env,
    encoding: 'utf8',
    timeout: o.timeoutMs ?? 5000,
    maxBuffer: o.maxBuffer ?? 4 << 20,
    stdio: ['ignore', 'pipe', 'ignore'],
    windowsHide: true,
  })
  return r.error ? undefined : { code: r.status ?? 1, out: r.stdout ?? '' }
}

const git = (cwd: string, ...args: string[]) => gitRun(cwd, args)

/**
 * 面板自己往任务目录里放的东西不算 Agent 的改动：拷进对话目录的图片会让 git
 * 把它当未跟踪文件列出来，看起来像是 Agent 新加的文件。
 * 排除名单由调用方从任务上记的 placedAttachments 传进来（见 server/attachments.ts），不按文件名猜。
 */
export type PlacedFiles = Iterable<string>

/** 相对路径按 git 的样子写（`/` 分隔、去掉开头的 `./`），和 ls-files 的输出对得上 */
const relPath = (p: string) => (p.startsWith('./') ? p.slice(2) : p).split(path.sep).join('/')

/** 只收任务目录里的相对路径：绝对路径和带 `..` 的一律不算，免得排除到别处去 */
function placedSet(ignore?: PlacedFiles) {
  const out = new Set<string>()
  for (const p of ignore ?? []) {
    const rel = relPath(p)
    if (rel && !rel.startsWith('/') && !/^[A-Za-z]:/.test(rel) && !rel.split('/').includes('..')) out.add(rel)
  }
  return out
}

/**
 * 当前未提交的改动：path → "增加/删除" 行数。不是 git 仓库时返回 null。
 * 包含未跟踪的新文件（按行数算新增）。
 */
export async function gitNumstat(cwd: string, ref = '', ignore?: PlacedFiles): Promise<Record<string, string> | null> {
  const inside = await git(cwd, 'rev-parse', '--is-inside-work-tree')
  if (inside.code !== 0 || inside.stdout.trim() !== 'true') return null
  // 和任务开始时的提交比：Agent 自己提交了的改动也算在内，不会因为提交就从「更改」里消失
  const base = ref && (await git(cwd, 'cat-file', '-e', `${ref}^{commit}`)).code === 0 ? ref : 'HEAD'
  const hasBase = (await git(cwd, 'rev-parse', '--verify', base)).code === 0
  const diff = await git(cwd, 'diff', '--numstat', ...(hasBase ? [base] : ['--cached']))
  const skip = placedSet(ignore)
  const out: Record<string, string> = {}
  for (const line of diff.stdout.split('\n')) {
    const m = line.match(/^(\d+|-)\t(\d+|-)\t(.+)$/)
    if (m && !skip.has(relPath(m[3]))) out[m[3]] = `${m[1] === '-' ? 0 : m[1]}/${m[2] === '-' ? 0 : m[2]}`
  }
  const untracked = await git(cwd, 'ls-files', '--others', '--exclude-standard')
  for (const p of untracked.stdout.split('\n').filter(Boolean).slice(0, 300)) {
    if (skip.has(relPath(p))) continue
    try {
      const full = path.join(cwd, p)
      const s = await stat(full)
      const n = s.size > 2_000_000 ? 0 : lines(await readFile(full, 'utf8'))
      out[p] = `${n}/0`
    } catch {
      // 文件不存在或读不了：按没有处理
    }
  }
  return out
}

/** 当前提交；不是 git 仓库或还没有提交时为空 */
export async function gitHead(cwd: string) {
  const r = await git(cwd, 'rev-parse', '--verify', 'HEAD')
  return r.code === 0 ? r.stdout.trim() : ''
}

/** HEAD 的移动里算「亲手做的改动」的几种：提交、修改上一次提交、撤销提交、cherry-pick（不含合并提交，合并带进来的是别的分支） */
const OWN_MOVE = /^(commit( \((amend|initial)\))?|revert|cherry-pick): /

/**
 * 一次合并提交里亲手改的文件：和 git 自动合并的结果比，不一样的就是解冲突（或合并时顺手）改的，自动合上的不算。
 * 旧版 git（2.35 以前）没有 --remerge-diff，退回「和两边都不一样的文件」，会多算自动合上的那几个，不会漏
 */
async function resolvedIn(cwd: string, sha: string): Promise<string[]> {
  const show = ['--name-only', '--no-renames', '--format=']
  let r = await git(cwd, 'show', '--remerge-diff', ...show, sha)
  if (r.code !== 0) r = await git(cwd, 'show', '-c', ...show, sha)
  return r.stdout.split('\n').filter(Boolean)
}

/**
 * HEAD 从 from 移到 to 之间，不是在这里亲手提交带进来的文件：拉代码（pull、merge、快进）、切分支、reset 换来的。
 * 按 HEAD 的 reflog 认：since（毫秒）之后每一步移动，提交类的那几步改的文件算自己的，其余移动带来的差异都不算；
 * 合并有冲突、解完再提交的那一步，亲手解的文件算自己的（见 resolvedIn）。
 * 读不到 reflog（关掉了、被清了）时认不出来，返回空集合（照旧全算）
 */
export async function syncedFiles(cwd: string, from: string, to: string, since: number): Promise<Set<string>> {
  const out = new Set<string>()
  if (!from || !to || from === to) return out
  const moved = await git(cwd, 'diff', '--name-only', '--no-renames', from, to)
  if (moved.code !== 0) return out
  const log = await git(cwd, 'reflog', 'show', '--date=unix', '--format=%H%x09%gd%x09%gs', '-n', '500', 'HEAD')
  if (log.code !== 0) return out
  const rows = log.stdout
    .split('\n')
    .map((l) => l.split('\t'))
    .filter((r) => r.length >= 3)
    .map(([sha, gd, gs]) => ({ sha, at: Number(gd.match(/@\{(\d+)\}/)?.[1] ?? NaN) * 1000, gs: gs ?? '' }))
  // 这一段里的移动（新的在前）；reflog 时间只到秒，往前放一秒
  const n = rows.findIndex((r) => !(r.at >= since - 1000))
  const span = n < 0 ? rows : rows.slice(0, n)
  if (!span.length) return out
  const own = new Set<string>()
  for (let i = 0; i < span.length; i++) {
    if (span[i].gs.startsWith('commit (merge): ')) for (const p of await resolvedIn(cwd, span[i].sha)) own.add(p)
    if (!OWN_MOVE.test(span[i].gs)) continue
    const prev = rows[i + 1]?.sha
    const r = prev
      ? await git(cwd, 'diff', '--name-only', '--no-renames', prev, span[i].sha)
      : await git(cwd, 'show', '--name-only', '--no-renames', '--format=', span[i].sha)
    for (const p of r.stdout.split('\n')) if (p) own.add(p)
  }
  for (const p of moved.stdout.split('\n')) if (p && !own.has(p)) out.add(p)
  return out
}

/** 两棵树（提交或快照）之间有差异的文件；读不出来返回 null */
export async function diffNames(cwd: string, a: string, b: string): Promise<Set<string> | null> {
  const r = await git(cwd, 'diff', '--name-only', '--no-renames', a, b)
  return r.code === 0 ? new Set(r.stdout.split('\n').filter(Boolean)) : null
}

/** 和任务开始时相比有变化的文件；ref 是任务开始时的提交 */
export async function gitChanges(
  cwd: string,
  baseline: Record<string, string>,
  ref = '',
  ignore?: PlacedFiles,
): Promise<FileChange[] | null> {
  const now = await gitNumstat(cwd, ref, ignore)
  if (!now) return null
  return Object.entries(now)
    .filter(([p, v]) => baseline[p] !== v)
    .map(([p, v]) => {
      const [add, del] = v.split('/').map(Number)
      return { path: p, add, del }
    })
}

/** 配了远端没有（没有远端的仓库推不了，父对话的推送收尾也就没有意义） */
export async function gitHasRemote(cwd: string): Promise<boolean> {
  const r = await git(cwd, 'remote')
  return r.code === 0 && r.stdout.trim() !== ''
}

/** 本地分支，最近提交的排在前面；current 是当前所在的分支（分离 HEAD 时为空） */
export async function gitBranches(cwd: string): Promise<{ current: string | null; branches: string[] }> {
  const list = await git(cwd, 'for-each-ref', '--sort=-committerdate', '--format=%(refname:short)', 'refs/heads')
  if (list.code !== 0) throw new Error(t('这个目录不是 git 仓库'))
  const head = await git(cwd, 'rev-parse', '--abbrev-ref', 'HEAD')
  const current = head.code === 0 && head.stdout.trim() !== 'HEAD' ? head.stdout.trim() : null
  return {
    current,
    branches: list.stdout
      .split('\n')
      .map((s) => s.trim())
      .filter(Boolean),
  }
}

/**
 * 切换到已有分支。只接受本地分支，分支名不从界面上随便传；
 * 有未提交的改动挡住时把 git 的说明原样交给用户。
 */
export async function gitCheckout(cwd: string, branch: string) {
  const { branches } = await gitBranches(cwd)
  if (!branches.includes(branch)) throw new Error(t('没有这个分支：{branch}', { branch }))
  const r = await gitRun(cwd, ['checkout', branch], { timeoutMs: 60_000 })
  if (r.code !== 0) throw new Error(r.stderr.trim() || r.stdout.trim() || t('切换分支失败'))
}

export const MAX_DIFF = 400_000

/** 起点：任务开始时的提交还在就用它，否则用当前提交 */
async function baseOf(cwd: string, ref: string) {
  if (ref && (await git(cwd, 'cat-file', '-e', `${ref}^{commit}`)).code === 0) return ref
  return (await git(cwd, 'rev-parse', '--verify', 'HEAD')).code === 0 ? 'HEAD' : ''
}

/** 一个文件和任务开始时相比的差异（unified diff）；新文件和整个文件都是新增 */
export async function gitFileDiff(cwd: string, ref: string, file: string) {
  const base = await baseOf(cwd, ref)
  let out = base ? (await git(cwd, 'diff', '--no-color', base, '--', file)).stdout : ''
  if (!out.trim()) {
    // 没跟踪的新文件：和空文件比
    const tracked = (await git(cwd, 'ls-files', '--error-unmatch', '--', file)).code === 0
    if (!tracked) out = (await git(cwd, 'diff', '--no-color', '--no-index', '--', '/dev/null', file)).stdout
  }
  return out.length > MAX_DIFF ? `${out.slice(0, MAX_DIFF)}\n${t('…（差异太长，只显示前面一部分）')}` : out
}

/**
 * 把一个文件恢复成任务开始时的样子：开始时就有的文件取回那时的内容，任务里新建的直接删掉。
 * 任务开始前就有未提交改动的文件不能恢复（那些改动没有保存过，恢复会一起丢掉），由调用方拦住。
 */
export async function gitRevertFile(cwd: string, ref: string, file: string) {
  const base = await baseOf(cwd, ref)
  const full = path.resolve(cwd, file)
  if (!full.startsWith(path.resolve(cwd) + path.sep)) throw new Error(t('文件不在项目目录里'))
  const existed = base && (await git(cwd, 'cat-file', '-e', `${base}:${file}`)).code === 0
  if (existed) {
    const r = await git(cwd, 'checkout', base, '--', file)
    if (r.code !== 0) throw new Error(r.stderr.trim() || t('恢复失败'))
    // checkout 会把文件放进暂存区，和开始时一样不留暂存
    await git(cwd, 'reset', '-q', '--', file)
  } else {
    await git(cwd, 'rm', '-q', '--cached', '--ignore-unmatch', '--', file)
    await unlink(full).catch((e) => {
      if (e?.code !== 'ENOENT') throw e
    })
  }
}

/** ref 之后这个分支上的提交（一行一个「短哈希 标题」），给交接摘要用；读不出来返回空 */
export async function branchCommits(cwd: string, ref: string, max = 20): Promise<string[]> {
  if (!ref) return []
  const r = await git(cwd, 'log', '--oneline', '--no-decorate', `-${max}`, `${ref}..HEAD`)
  return r.code === 0 ? r.stdout.split('\n').filter(Boolean) : []
}

/**
 * 工作区现在的样子写成一棵树（含没跟踪的新文件），用一个临时暂存区，不碰真正的暂存区和提交。
 * 评审要「上一轮评审之后改了什么」：记下这棵树，下一轮和它比就是增量。读不出来返回空
 */
export async function gitSnapshot(cwd: string, ignore?: PlacedFiles): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), 'ap-snap-'))
  const env = { ...process.env, GIT_INDEX_FILE: path.join(dir, 'index') }
  const run = (...args: string[]) => gitRun(cwd, args, { env, timeoutMs: 30_000 })
  try {
    // 从真正的暂存区拷一份起步：里面有文件的时间戳和大小，add 只需重新读改过的文件；
    // 只 read-tree HEAD 的话每个文件都要重新算哈希，大仓库每轮对话都这样做会卡好几秒
    const index = (await git(cwd, 'rev-parse', '--git-path', 'index')).stdout.trim()
    const source = index && path.resolve(cwd, index)
    const seeded =
      !!source &&
      (await copyFile(source, env.GIT_INDEX_FILE)
        // 拷贝要带上原暂存区的修改时间：git 靠「条目时间不早于暂存区文件时间」认出同一秒里改过的文件再去比内容，
        // 拷出来的文件时间是现在，同一秒里改了、大小又没变的文件就被当成没改，这一轮的改动整个漏掉
        .then(() => stat(source))
        .then((st) => utimes(env.GIT_INDEX_FILE, st.atime, st.mtime))
        .then(
          () => true,
          () => false,
        ))
    const head = (await git(cwd, 'rev-parse', '--verify', 'HEAD')).code === 0
    if (!seeded && head && (await run('read-tree', 'HEAD')).code !== 0) return ''
    // 面板放进来的附件不是改动（见 placedSet）；literal 让文件名里的 * ? [ 按字面比较
    const paths = ['.', ...[...placedSet(ignore)].map((p) => `:(exclude,literal)${p}`)]
    if ((await run('add', '-A', '--', ...paths)).code !== 0) return ''
    const tree = await run('write-tree')
    return tree.code === 0 ? tree.stdout.trim() : ''
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {})
  }
}

/** 一次交给评审的差异上限（字）：再长就只附文件列表，完整差异另存文件 */
const REVIEW_DIFF_MAX = 60_000
/** 每处改动前后带几行没改的代码：够看懂改动在哪、接着什么，又不至于把整个函数（几千行的组件）都带进来 */
const REVIEW_CONTEXT = 10
/** 太长时退回的上下文行数 */
const REVIEW_CONTEXT_SHORT = 3
/**
 * 只列进文件清单、不放进差异正文的文件：锁文件、压缩产物、快照这类机器生成的内容，
 * 评审看不出对错，却能把一份差异撑过上限（一次依赖升级的 package-lock.json 就有上万行）
 */
export const REVIEW_SKIP = [
  'package-lock.json',
  'pnpm-lock.yaml',
  'yarn.lock',
  'bun.lockb',
  'Cargo.lock',
  'go.sum',
  'poetry.lock',
  'composer.lock',
  '*.min.js',
  '*.min.css',
  '*.map',
  '*.snap',
]
const skipSpecs = REVIEW_SKIP.map((p) => `:(exclude,glob)**/${p}`)

/**
 * 交给评审的改动（ADR 0010、0013）：since 给了就是上一轮评审之后的增量，否则是任务开始以来的全部改动。
 * files 给了就只取这些文件（空数组就是没有改动）：对话开得久时任务基线早，基线之后合进来的子对话、别人的提交都会算进「全部改动」，
 * 评审只该看这一次要它评的那几个文件。
 * 每处改动只带前后几行（不用 -W 带整个函数）：评审只评改动的行，几千行的组件整个函数塞进去既撑大提示词，
 * 又引着它去评没改的代码。太长时退回更少的上下文，仍太长由调用方存文件
 */
export async function reviewDiff(cwd: string, ref: string, since = '', files?: string[], ignore?: PlacedFiles) {
  const snapshot = await gitSnapshot(cwd, ignore)
  if (!snapshot) return null
  const from = since || (await baseOf(cwd, ref))
  if (!from) return null
  const head = await gitHead(cwd)
  // 点名了文件却一个都没有：这个对话没改过文件
  if (files && !files.length) return { snapshot, head, from, stat: '', diff: '', full: '' }
  const scope = files ? ['--', ...files] : ['--', '.']
  const stat = (await git(cwd, 'diff', '--stat=120', from, snapshot, ...scope)).stdout.trim()
  if (!stat) return { snapshot, head, from, stat: '', diff: '', full: '' }
  const body = [...scope, ...skipSpecs]
  const full = (await git(cwd, 'diff', '--no-color', `-U${REVIEW_CONTEXT}`, from, snapshot, ...body)).stdout
  const diff =
    full.length <= REVIEW_DIFF_MAX
      ? full
      : (await git(cwd, 'diff', '--no-color', `-U${REVIEW_CONTEXT_SHORT}`, from, snapshot, ...body)).stdout
  return { snapshot, head, from, stat, diff: diff.length <= REVIEW_DIFF_MAX ? diff : '', full }
}

/** 一段改动：from、to 都是 gitSnapshot 记下的树 */
export interface TreeSpan {
  from: string
  to: string
}

/**
 * 几段改动合起来改了哪些文件、各增删多少行（按出现的先后排）。
 * 不认重命名：改名记成删掉旧文件、新建新文件，撤销时也按这两步各自回退
 */
export async function spansNumstat(cwd: string, spans: TreeSpan[]): Promise<FileChange[]> {
  const out = new Map<string, FileChange>()
  for (const s of spans) {
    if (s.from === s.to) continue
    const r = await git(cwd, 'diff', '--numstat', '--no-renames', s.from, s.to)
    if (r.code !== 0) throw new Error(r.stderr.trim() || t('读不出改动'))
    for (const line of r.stdout.split('\n')) {
      const m = line.match(/^(\d+|-)\t(\d+|-)\t(.+)$/)
      if (!m) continue
      const add = m[1] === '-' ? 0 : Number(m[1])
      const del = m[2] === '-' ? 0 : Number(m[2])
      const had = out.get(m[3])
      if (had) {
        had.add += add
        had.del += del
      } else out.set(m[3], { path: m[3], add, del })
    }
  }
  return [...out.values()]
}

/**
 * 几段改动里这几个文件最后是新建、修改还是删掉了（「本轮产出」用）：第一次出现是新建的算新建，
 * 最后一段删掉的算删掉。不认重命名，和 spansNumstat 一致
 */
export async function spansNameStatus(cwd: string, spans: TreeSpan[], files: string[]) {
  // 第一段里的状态说明改之前在不在，最后一段的说明改完还在不在
  const first = new Map<string, string>()
  const last = new Map<string, string>()
  const out = new Map<string, 'added' | 'modified' | 'deleted'>()
  if (!files.length) return out
  for (const s of spans) {
    if (s.from === s.to) continue
    const r = await git(cwd, 'diff', '--name-status', '--no-renames', s.from, s.to, '--', ...files)
    if (r.code !== 0) throw new Error(r.stderr.trim() || t('读不出改动'))
    for (const line of r.stdout.split('\n')) {
      const m = line.match(/^([AMDT])\t(.+)$/)
      if (!m) continue
      if (!first.has(m[2])) first.set(m[2], m[1])
      last.set(m[2], m[1])
    }
  }
  for (const [f, a] of first) out.set(f, last.get(f) === 'D' ? 'deleted' : a === 'A' ? 'added' : 'modified')
  return out
}

/** 一个文件在几段改动里的差异，按先后拼起来 */
export async function spansFileDiff(cwd: string, spans: TreeSpan[], file: string) {
  const parts: string[] = []
  for (const s of spans) {
    if (s.from === s.to) continue
    const r = await git(cwd, 'diff', '--no-color', '--no-renames', s.from, s.to, '--', file)
    if (r.code !== 0) throw new Error(r.stderr.trim() || t('读不出改动'))
    if (r.stdout.trim()) parts.push(r.stdout)
  }
  const out = parts.join('\n')
  return out.length > MAX_DIFF ? `${out.slice(0, MAX_DIFF)}\n${t('…（差异太长，只显示前面一部分）')}` : out
}

/**
 * 几段改动的完整差异（工作总结取关键代码用，见 server/summary/diff.ts）：一段失败就报错，由调用方决定跳过；
 * 不截断，字数由调用方按自己的上限截
 */
export async function spansDiff(cwd: string, spans: TreeSpan[]) {
  const parts: string[] = []
  for (const s of spans) {
    if (!s.from || !s.to || s.from === s.to) continue
    const r = await git(cwd, 'diff', '--no-color', '--no-renames', '-U3', s.from, s.to)
    if (r.code !== 0) throw new Error(r.stderr.trim() || t('读不出改动'))
    if (r.stdout.trim()) parts.push(r.stdout)
  }
  return parts.join('\n')
}

/**
 * 树里一个文件的内容，按检出到工作区的样子给（换行符、过滤器都按仓库设置转换）：
 * Windows 上 autocrlf 时树里存的是 LF、工作区是 CRLF，直接比会每一行都对不上。没有这个文件返回 null
 */
export async function blobAt(cwd: string, tree: string, file: string): Promise<Buffer | null> {
  const r = await gitRaw(cwd, ['cat-file', '--filters', `${tree}:${file}`])
  if (r.code === 0) return r.stdout
  // 树本身不在了（太久以前的快照被 git 清理了）和「这个文件不在树里」要分开：前者不能当成文件不存在
  const tree0 = await gitRaw(cwd, ['cat-file', '-e', `${tree}^{tree}`])
  if (tree0.code !== 0) throw new Error(t('改动记录已经被 git 清理，没法撤销'))
  return null
}

const same = (a: Buffer | null, b: Buffer | null) => (a === null || b === null ? a === b : a.equals(b))

/** 文本文件（不含 NUL 字节）的换行统一成 LF；二进制原样返回 */
const isText = (b: Buffer) => !b.includes(0)
const toLf = (b: Buffer) => (isText(b) ? Buffer.from(b.toString('latin1').replace(/\r\n/g, '\n'), 'latin1') : b)

/**
 * 只差换行符也算一样：Windows 上 autocrlf 时快照取出来是 CRLF，而 Agent / 用户写进工作区的常常是 LF，
 * 按字节比每一行都对不上，撤销会误报「后来又被改过」（Windows CI 上撤销的用例全挂）
 */
const sameText = (a: Buffer | null, b: Buffer | null) =>
  same(a, b) || (a !== null && b !== null && isText(a) && isText(b) && toLf(a).equals(toLf(b)))

/** 按 like 的换行风格写回：工作区原来是 LF 就写 LF、是 CRLF 就写 CRLF，撤销不顺手把整个文件的换行换掉 */
function eolLike(content: Buffer, like: Buffer | null): Buffer {
  if (!like || !isText(content) || !isText(like)) return content
  const lf = toLf(content)
  return like.includes('\r\n') ? Buffer.from(lf.toString('latin1').replace(/\n/g, '\r\n'), 'latin1') : lf
}

/** 三方合并一个文件：在 mine 上撤掉 base → other 的改动。有冲突或是二进制文件时返回 null */
async function mergeText(cwd: string, mine: Buffer, base: Buffer, other: Buffer): Promise<Buffer | null> {
  const dir = await mkdtemp(path.join(tmpdir(), 'ap-undo-'))
  try {
    const f = (n: string) => path.join(dir, n)
    await Promise.all([writeFile(f('mine'), mine), writeFile(f('base'), base), writeFile(f('other'), other)])
    // 退出码是冲突的个数，负数是出错（含二进制文件）
    const r = await gitRaw(cwd, ['merge-file', '-p', f('mine'), f('base'), f('other')])
    return r.code === 0 ? r.stdout : null
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {})
  }
}

export interface UndoConflict {
  path: string
  reason: string
}

/** 一段改动里一个文件前后的内容 */
interface FileSpan {
  before: Buffer | null
  after: Buffer | null
}

/** 现在是不是比更早几轮改它之前还早（单独撤一个文件会连着每一轮一起撤）；从近的往远的看，对上就停 */
async function beforeEarlier(cwd: string, cur: Buffer | null, file: string, earlier: TreeSpan[]) {
  for (const s of [...earlier].reverse()) {
    // 太久以前的快照可能已经被 git 清理了：这次又不撤那几轮，看不了就当对不上
    const was = await blobAt(cwd, s.from, file).catch(() => undefined)
    if (was !== undefined && sameText(cur, was)) return true
  }
  return false
}

/** 一个文件从现在的样子往回撤，规则见 undoSpans；撤不了返回原因 */
async function undoFile(
  cwd: string,
  file: string,
  original: Buffer | null,
  steps: FileSpan[],
  earlier: TreeSpan[],
): Promise<{ content: Buffer | null } | string> {
  let cur = original
  for (let i = steps.length - 1; i >= 0; i--) {
    const { before, after } = steps[i]
    if (sameText(cur, after)) {
      cur = before
      continue
    }
    // 现在就是哪一段改之前的样子：从那一段起都已经撤过了
    const undone = steps
      .slice(0, i + 1)
      .map((s) => sameText(cur, s.before))
      .lastIndexOf(true)
    if (undone >= 0) {
      i = undone
      continue
    }
    if (await beforeEarlier(cwd, cur, file, earlier)) break
    // 之后又改过：新建的文件被改了、删掉的文件又建回来了，都没法只撤这一段
    if (cur === null) return t('这个文件后来被删掉了')
    if (before === null) return t('这一轮新建的文件后来又被改过')
    if (after === null) return t('这一轮删掉的文件后来又建了回来')
    // 三份统一成 LF 再合：换行风格不同会让每一行都算冲突
    const merged = await mergeText(cwd, toLf(cur), toLf(after), toLf(before))
    if (!merged) return t('这一轮改过的地方后来又被改过')
    cur = merged
  }
  // 写回时照工作区现在的换行风格
  return { content: cur && eolLike(cur, original) }
}

/**
 * 撤销几段改动（一轮对话改的文件）：只撤这几段自己的改动，之后别人（用户、后面几轮）又改的地方保留。
 * 规则和不是 git 的项目那份（server/turn/keep/undo.ts）一样。每个文件从现在的内容出发，按从后往前的顺序撤掉每一段：
 * - 现在的内容就是这段改完的样子：直接换回改之前的
 * - 已经是某一段改之前的样子（先单独撤过这个文件、用户自己还原过）：从那一段起都不用再撤。
 *   还拿后面的段去合的话，同一处改过两轮的会算成冲突，一个文件都撤不了
 * - 比更早几轮（earlier，这次不撤的）改它之前还早、或者就是对话开始时的样子：这几段早就不在了，不动
 * - 以前单独撤掉过它的那几轮、只有别的对话改了它的那几轮（mine 里没有）：不撤，不然会把别人改的带走
 * - 之后又改过：做三方合并，只撤这段的改动；改到了同一处、或是二进制文件，就算冲突
 * 有任何一个文件冲突时一个都不写，把冲突列出来交给调用方；全部算好再一起写进工作区。
 * 只改工作区的文件，不碰暂存区和提交（Agent 这一轮提交过的话，撤销后会多出没提交的改动）
 */
export async function undoSpans(
  cwd: string,
  spans: TreeSpan[],
  files: string[],
  earlier: (file: string) => TreeSpan[] = () => [],
  mine: (file: string) => TreeSpan[] = () => spans,
): Promise<{ ok: true; files: string[] } | { ok: false; conflicts: UndoConflict[] }> {
  const root = path.resolve(cwd)
  const plan = new Map<string, Buffer | null>()
  const conflicts: UndoConflict[] = []
  for (const file of files) {
    const full = path.resolve(root, file)
    if (!full.startsWith(root + path.sep)) {
      conflicts.push({ path: file, reason: t('文件不在项目目录里') })
      continue
    }
    const now: Buffer | null = await readFile(full).catch((e) => {
      if (e?.code === 'ENOENT') return null
      throw e
    })
    const steps: FileSpan[] = []
    for (const s of mine(file)) {
      if (s.from === s.to) continue
      const [before, after] = await Promise.all([blobAt(cwd, s.from, file), blobAt(cwd, s.to, file)])
      if (!sameText(before, after)) steps.push({ before, after })
    }
    const r = await undoFile(cwd, file, now, steps, earlier(file))
    if (typeof r === 'string') conflicts.push({ path: file, reason: r })
    else plan.set(file, r.content)
  }
  if (conflicts.length) return { ok: false, conflicts }
  const done: string[] = []
  for (const [file, content] of plan) {
    const full = path.resolve(root, file)
    const now = await readFile(full).catch(() => null)
    if (sameText(now, content)) continue
    if (content === null) {
      await unlink(full).catch((e) => {
        if (e?.code !== 'ENOENT') throw e
      })
      // Agent 这一轮 add 过的新文件：暂存区里也去掉，不然 git status 里留一条「新增后删除」
      if ((await git(cwd, 'cat-file', '-e', `HEAD:${file}`)).code !== 0)
        await git(cwd, 'rm', '-q', '--cached', '--ignore-unmatch', '--', file)
    } else {
      await mkdir(path.dirname(full), { recursive: true })
      await writeFile(full, content)
    }
    done.push(file)
  }
  return { ok: true, files: done }
}
