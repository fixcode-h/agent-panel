/**
 * 项目里的文件、文件夹改名（移动）和删除的统一入口（版本管理服务，ADR 0073；开放给插件）：磁盘上照做，在 P4 工作区里再记成
 * p4 move / delete（不提交；本来就在某个变更列表里打开着的留在那个列表）。只动磁盘的话库里的旧文件一直在，同事更新下来还是旧名字。
 * 写内容走 server/project-data 的 writeTracked，这里只管这两种。不在 P4 工作区里时一条 p4 都不跑。
 *
 * P4 那边一律用 -k（只改服务器上的记录，不动本地文件）：磁盘操作由这里做，P4 连不上、文件不在库里时改名和删除照样成功。
 * P4 没记上时返回原因给调用方带给用户：不说的话改名看着成功了，提交时才发现库里还是旧的
 */
import { existsSync } from 'node:fs'
import { chmod, lstat, readdir, rename, rm, stat } from 'node:fs/promises'
import path from 'node:path'
import { realUnder } from '../disk/real-path.ts'
import { log } from '../log.ts'
import { p4Runner, parseZtag, type P4Run } from '../p4-split.ts'
import { detectVcs } from './detect.ts'
import { p4Esc, p4Tree } from './p4-path.ts'
import { fileKey, P4_NOT_OURS, P4_REFUSED, p4Open, p4WritePlan } from './p4-plan.ts'

/** 命令行一次最多带这么多个文件：Windows 上一条命令最长 32K 字符 */
const CHUNK = 50

/** 一个 P4 认识的文件：在库里并且本地同步过，或者已经打开着（新加的、改名来的） */
interface Known {
  /** 本地路径 */
  file: string
  /** edit / add / move/add……；没打开是空的 */
  action: string
  /** 打开着时在哪个变更列表：default 或编号 */
  change: string
  /** 改名来的（move/add）：原来那个文件的库路径（p4 给的，已经转义过） */
  movedFrom: string
}

const why = (list: (string | undefined)[]) => [...new Set(list.filter(Boolean))].join('；')
const spec = (abs: string, dir: boolean) => (dir ? p4Tree(abs) : p4Esc(abs))
const lines = (s: string) =>
  s
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)

/** 分批跑，收齐没办成的。退出码不可靠：几个文件没办成 p4 也常常退 0，原因还写在 stdout 上 */
async function batched(files: string[], fn: (part: string[]) => Promise<string | undefined>) {
  const bad: (string | undefined)[] = []
  for (let i = 0; i < files.length; i += CHUNK) bad.push(await fn(files.slice(i, i + CHUNK)))
  return why(bad)
}

const cmd = (run: P4Run, head: string[], specs: string[]) =>
  batched(specs, async (part) => {
    const r = await run([...head, ...part])
    return why([...lines(r.err), ...lines(r.out).filter((l) => P4_REFUSED.test(l))]) || (r.ok ? '' : r.out.trim())
  })

const open = (run: P4Run, verb: 'edit' | 'add', files: string[]) => batched(files, (part) => p4Open(run, verb, part))

/** P4 认识这些（文件，或一个目录下面的，写成 p4 参数）里的哪些文件；问不到（连不上、没登录）时 error 是原因 */
async function knownFiles(run: P4Run, specs: string[]): Promise<{ files: Known[]; error?: string }> {
  // depotFile 用不上也要带：parseZtag 靠每条记录开头那个键分条
  const fields = 'depotFile,clientFile,headAction,haveRev,action,change,movedFile'
  const r = await run(['-ztag', 'fstat', '-T', fields, ...specs])
  const files = parseZtag(r.out)
    .filter((x) => x.clientFile && !/delete/.test(x.action ?? x.headAction ?? '') && (x.action || x.haveRev))
    .map((x) => ({
      file: x.clientFile,
      action: x.action ?? '',
      change: x.change || 'default',
      movedFrom: x.movedFile ?? '',
    }))
  const bad = lines(r.err).filter((l) => !P4_NOT_OURS.test(l) && !/no such file/i.test(l))
  return { files, ...(!files.length && bad.length ? { error: bad.join('；') } : {}) }
}

/** 记成删除：打开着的先取消（只取消记录），再标删除，留在原来的变更列表里。改名来的删掉的是原来那个文件 */
async function dropFiles(run: P4Run, files: Known[]) {
  const opened = files.filter((f) => f.action).map((f) => p4Esc(f.file))
  const bad = [await cmd(run, ['revert', '-k'], opened)]
  const byChange = new Map<string, string[]>()
  for (const f of files) {
    // 只在本地 add 过、还没提交的：取消打开就够了，库里没有这个文件
    if (/add|branch/.test(f.action) && !f.movedFrom) continue
    byChange.set(f.change, [...(byChange.get(f.change) ?? []), f.movedFrom || p4Esc(f.file)])
  }
  for (const [change, list] of byChange) bad.push(await cmd(run, ['delete', '-k', '-c', change], list))
  return why(bad)
}

/**
 * 记成改名。p4 move 不肯的（新位置在库里有文件：盖掉的，或刚标了删除、还没提交的）记成「旧的删除 + 新的改动」：
 * 内容一样能交上去，只是历史不连着。不用 -f：它会盖过去，但旧文件留在库里
 */
async function recordMove(run: P4Run, from: string, to: string, dir: boolean) {
  const failed = await cmd(run, ['move', '-k', spec(from, dir)], [spec(to, dir)])
  if (!failed) return ''
  // 只改大小写、服务器又不分大小写：p4 当成同一个文件，记不了；照下面「删旧的 + 改新的」做会把它标成删除
  if (from.toLowerCase() === to.toLowerCase())
    return `${failed}（P4 服务器不分大小写，只改大小写的改名记不上，库里还是原来的名字）`
  // 没移成的还按原来的名字打开着；一个都没有就是全移好了，p4 说的是文件夹里早就标了删除、本来就不用移的那些
  const left = await knownFiles(run, [spec(from, dir)])
  if (left.error) return failed
  const bad: string[] = []
  for (const f of left.files) {
    const dest = dir ? path.join(to, path.relative(from, f.file)) : to
    bad.push(await dropFiles(run, [f]))
    const plan = await p4WritePlan(run, [dest])
    bad.push(plan.error ?? '', await open(run, 'edit', plan.edit), await open(run, 'add', plan.add))
  }
  return why(bad)
}

/**
 * 不在 P4 工作区里返回 undefined。在上一级目录里跑：abs 自己可能马上要改名、删掉。
 * at 把路径换成 P4 认的真实位置：上级目录是软链接的（`.claude/skills` 链到 `.agents/skills`）换掉，自己是链接的不跟
 */
async function p4In(abs: string) {
  const cwd = path.dirname(abs)
  const vcs = await detectVcs(cwd).catch(() => undefined)
  if (vcs?.vcs !== 'p4') return undefined
  const at = async (f: string) => path.join(await realUnder(vcs.root, path.dirname(f)), path.basename(f))
  return { run: p4Runner(cwd), at }
}

function said(what: string, file: string, reason: string) {
  if (!reason) return undefined
  log.warn('vcs', `${what}没记进 P4`, { file, why: reason })
  return reason
}

/** 改名或移动一个文件 / 文件夹（to 的上级目录要在）。返回没记进 P4 的原因（磁盘上已经改好了）；磁盘上改不了抛错 */
export async function moveTracked(from: string, to: string): Promise<string | undefined> {
  const dir = (await lstat(from)).isDirectory()
  const p4 = await p4In(from)
  if (!p4) {
    await rename(from, to)
    return undefined
  }
  const { run } = p4
  ;[from, to] = [await p4.at(from), await p4.at(to)]
  const st = await knownFiles(run, [spec(from, dir)])
  // 先签出再改名：p4 move 只认打开着的文件，签出还会去掉只读——改完名常常接着要改里面的内容
  const closed = st.files.filter((f) => !f.action).map((f) => f.file)
  const checkout = await open(run, 'edit', closed)
  try {
    await rename(from, to)
  } catch (e) {
    // 没改成名：刚签出的退回去（-a 只退没改过的），不留一串没改动的文件在变更列表里
    await cmd(run, ['revert', '-a'], closed.map(p4Esc))
    throw e
  }
  // P4 没签出来的还是只读，而新位置库里没有、以后也签不出来：不去掉只读，Windows 上这份就再也存不进去
  if (st.error || checkout) for (const f of dir ? await filesIn(to) : [to]) await chmod(f, 0o644).catch(() => undefined)
  return said('改名', to, why([st.error, checkout, st.files.length ? await recordMove(run, from, to, dir) : '']))
}

/** 删一个文件 / 文件夹（连同里面的全部），软链接只删链接自己。返回没记进 P4 的原因；磁盘上删不掉抛错 */
export async function removeTracked(abs: string): Promise<string | undefined> {
  const dir = (await lstat(abs)).isDirectory()
  const p4 = await p4In(abs)
  const st = p4 && (await knownFiles(p4.run, [spec(await p4.at(abs), dir)]))
  // 链到目录的链接（Windows 上还有联接点）也要 recursive 才删得掉，Node 不会跟进去
  await rm(abs, { recursive: true })
  return said('删除', abs, why([st?.error, p4 && st?.files.length ? await dropFiles(p4.run, st.files) : '']))
}

/**
 * 磁盘上已经删掉的一批文件，P4 里也不留：只是本地加进去的取消打开，库里有的记成删除，留在原来的变更列表里。
 * 返回没办成的原因（没有就是空串）
 */
export async function forgetTracked(run: P4Run, files: string[]): Promise<string> {
  const bad: (string | undefined)[] = []
  for (let i = 0; i < files.length; i += CHUNK) {
    const st = await knownFiles(run, files.slice(i, i + CHUNK).map(p4Esc))
    bad.push(st.error, st.files.length ? await dropFiles(run, st.files) : '')
  }
  return why(bad)
}

/** 一次最多登记这么多个文件：再多就是整个大目录删掉、挪走了，一个个登记要让 Agent 等很久 */
const RECORD_MAX = 500

export interface DiskMove {
  from: string
  to: string
  /** 挪的是整个目录 */
  dir: boolean
}

/** 登记结果。was 是登记之前这些文件在 P4 里什么样：没打开着的 action 是空的，新位置库里没有的不在里面 */
export interface Recorded {
  deleted: string[]
  moved: { from: string; to: string }[]
  was: { file: string; action: string; change: string }[]
  /** 挪到了 P4 忽略的位置（.p4ignore）、只登记了删除的，这是新位置。它们的老位置在 deleted 里 */
  ignored: string[]
  /** 太多了没登记，这是文件数 */
  many?: number
  /** 没办成的原因，没有就是空串 */
  error: string
}

/**
 * 挪到 P4 忽略的位置去了的（`mv x.log.txt Saved/`、备份成 *.bak），返回新位置的键。p4 add 不收忽略的文件，p4 move 却照收：
 * 登记成改名就把一份备份、日志提交给大家了。老位置本来就是忽略的（硬加进库的）不算，人家就是要它在库里
 */
async function intoIgnored(run: P4Run, pairs: { from: string; to: string }[]) {
  const hit = new Set<string>()
  for (let i = 0; i < pairs.length; i += CHUNK / 2) {
    const part = pairs.slice(i, i + CHUNK / 2)
    // 要的是本地路径原样，不是转义过的。服务器太旧、问不到就当没有忽略的
    const r = await run(['ignores', '-i', ...part.flatMap((p) => [p.to, p.from])])
    const list = new Set(lines(r.out).flatMap((l) => (l.endsWith(' ignored') ? [fileKey(l.slice(0, -8))] : [])))
    for (const p of part) if (list.has(fileKey(p.to)) && !list.has(fileKey(p.from))) hit.add(fileKey(p.to))
  }
  return hit
}

/**
 * 磁盘上已经删掉（gone，dir 是整个目录）、改好名（moves）的，在 P4 里跟着登记：没签出过的先签出再记成改名；打开着的留在原来的变更列表里。
 * 挪到 P4 忽略的位置去的只登记删除。P4 不认识的（没进过库、也没 add 的）什么都不做
 */
export async function recordOnDisk(
  run: P4Run,
  gone: { path: string; dir?: boolean }[],
  moves: DiskMove[],
): Promise<Recorded> {
  const out: Recorded = { deleted: [], moved: [], was: [], ignored: [], error: '' }
  // 整个目录没了的只问一次目录，不一个个文件问
  const tops = new Map(gone.map((g) => [goneTop(g.path), !!g.dir || goneTop(g.path) !== g.path]))
  const specs = [
    ...new Set([
      ...[...tops].map(([top, dir]) => spec(top, dir)),
      ...moves.flatMap((m) => [spec(m.from, m.dir), spec(m.to, m.dir)]),
    ]),
  ]
  const { files: known, error } = await batchKnown(run, specs)
  const bad: (string | undefined)[] = [error]
  const under = (f: Known, top: string) =>
    fileKey(f.file) === fileKey(top) || fileKey(f.file).startsWith(`${fileKey(top)}/`)
  const moving = moves
    .map((m) => ({ ...m, files: known.filter((f) => under(f, m.from)) }))
    .filter((m) => m.files.length)
  const drop = known.filter(
    (f) => !existsSync(f.file) && [...tops.keys()].some((t) => under(f, t)) && !moves.some((m) => under(f, m.from)),
  )
  const count = drop.length + moving.reduce((n, m) => n + m.files.length, 0)
  if (count > RECORD_MAX) return { ...out, many: count, error: why(bad) }
  out.was = known.map(({ file, action, change }) => ({ file, action, change }))
  if (drop.length) {
    const failed = await dropFiles(run, drop)
    // 几个里有一个没办成（别人独占着）：再问一次，剩下的照样说登记好了
    const left = failed
      ? await batchKnown(
          run,
          drop.map((f) => p4Esc(f.file)),
        )
      : { files: [], error: '' }
    bad.push(failed)
    if (!left.error)
      out.deleted = drop.map((f) => f.file).filter((f) => !left.files.some((x) => fileKey(x.file) === fileKey(f)))
  }
  // p4 move 只认打开着的文件；磁盘上已经是新名字了，签出也只改记录（-k）
  const closed = moving.flatMap((m) => m.files.filter((f) => !f.action).map((f) => p4Esc(f.file)))
  bad.push(await cmd(run, ['edit', '-k', '-c', 'default'], closed))
  const pairsOf = (m: (typeof moving)[number]) =>
    m.files.map((f) => ({ from: f.file, to: m.dir ? path.join(m.to, path.relative(m.from, f.file)) : m.to }))
  const ignored = await intoIgnored(run, moving.flatMap(pairsOf))
  for (const m of moving) {
    const failed = await recordMove(run, m.from, m.to, m.dir)
    const pairs = pairsOf(m)
    // 目录挪完、同一条命令又删掉了里面几个的：新位置没有的只算删了老的，不留一个磁盘上没有的新文件，不然整个 changelist 交不上去
    const lost = failed ? [] : pairs.filter((p) => !existsSync(p.to) || ignored.has(fileKey(p.to)))
    bad.push(
      failed,
      lost.length
        ? await forgetTracked(
            run,
            lost.map((p) => p.to),
          )
        : '',
    )
    out.deleted.push(...lost.map((p) => p.from))
    out.ignored.push(...lost.filter((p) => ignored.has(fileKey(p.to))).map((p) => p.to))
    if (!failed) out.moved.push(...pairs.filter((p) => !lost.includes(p)))
    // 没签出过的文件是只读的，挪过去还是：已经打开着了，和 p4 自己改名一样去掉只读，不然接着改写不进去
    for (const { to } of failed ? [] : pairs) {
      const st = await stat(to).catch(() => null)
      if (st && !(st.mode & 0o200)) await chmod(to, st.mode | 0o200).catch(() => undefined)
    }
  }
  return { ...out, error: why(bad) }
}

async function batchKnown(run: P4Run, specs: string[]) {
  const files: Known[] = []
  const bad: (string | undefined)[] = []
  for (let i = 0; i < specs.length; i += CHUNK) {
    const st = await knownFiles(run, specs.slice(i, i + CHUNK))
    files.push(...st.files)
    bad.push(st.error)
  }
  return { files, error: why(bad) }
}

/** 连着上级目录一起没了的，最上面那个没了的目录；只是自己没了的就是它自己 */
function goneTop(file: string) {
  let top = file
  while (path.dirname(top) !== top && !existsSync(path.dirname(top))) top = path.dirname(top)
  return top
}

const filesIn = async (dir: string) =>
  (await readdir(dir, { withFileTypes: true, recursive: true }))
    .filter((e) => e.isFile())
    .map((e) => path.join(e.parentPath, e.name))
