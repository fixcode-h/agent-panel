/**
 * 项目里的文件、文件夹改名（移动）和删除的统一入口（版本管理服务，ADR 0073；开放给插件）：磁盘上照做，在 P4 工作区里再记成
 * p4 move / delete（不提交；本来就在某个变更列表里打开着的留在那个列表）。只动磁盘的话库里的旧文件一直在，同事更新下来还是旧名字。
 * 写内容走 server/project-data 的 writeTracked，这里只管这两种。不在 P4 工作区里时一条 p4 都不跑。
 *
 * P4 那边一律用 -k（只改服务器上的记录，不动本地文件）：磁盘操作由这里做，P4 连不上、文件不在库里时改名和删除照样成功。
 * P4 没记上时返回原因给调用方带给用户：不说的话改名看着成功了，提交时才发现库里还是旧的
 */
import { chmod, readdir, rename, rm, stat } from 'node:fs/promises'
import path from 'node:path'
import { log } from '../log.ts'
import { p4Runner, parseZtag, type P4Run } from '../p4-split.ts'
import { detectVcs } from './detect.ts'
import { p4Esc, p4Tree } from './p4-path.ts'
import { P4_NOT_OURS, P4_REFUSED, p4Open, p4WritePlan } from './p4-plan.ts'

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

/** 不在 P4 工作区里返回 undefined。在上一级目录里跑：abs 自己可能马上要改名、删掉 */
async function p4In(abs: string): Promise<P4Run | undefined> {
  const cwd = path.dirname(abs)
  const vcs = await detectVcs(cwd).catch(() => undefined)
  return vcs?.vcs === 'p4' ? p4Runner(cwd) : undefined
}

function said(what: string, file: string, reason: string) {
  if (!reason) return undefined
  log.warn('vcs', `${what}没记进 P4`, { file, why: reason })
  return reason
}

/** 改名或移动一个文件 / 文件夹（to 的上级目录要在）。返回没记进 P4 的原因（磁盘上已经改好了）；磁盘上改不了抛错 */
export async function moveTracked(from: string, to: string): Promise<string | undefined> {
  const dir = (await stat(from)).isDirectory()
  const run = await p4In(from)
  if (!run) {
    await rename(from, to)
    return undefined
  }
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

/** 删一个文件 / 文件夹（连同里面的全部）。返回没记进 P4 的原因；磁盘上删不掉抛错 */
export async function removeTracked(abs: string): Promise<string | undefined> {
  const dir = (await stat(abs)).isDirectory()
  const run = await p4In(abs)
  const st = run ? await knownFiles(run, [spec(abs, dir)]) : undefined
  await rm(abs, { recursive: dir })
  return said('删除', abs, why([st?.error, run && st?.files.length ? await dropFiles(run, st.files) : '']))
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

const filesIn = async (dir: string) =>
  (await readdir(dir, { withFileTypes: true, recursive: true }))
    .filter((e) => e.isFile())
    .map((e) => path.join(e.parentPath, e.name))
