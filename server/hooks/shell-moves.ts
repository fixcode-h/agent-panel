/**
 * 命令要删掉、挪走、盖掉哪些文件：rm、mv、Remove-Item、Move-Item、cp、sed -i……，跑之前按磁盘上的样子展开成一个个文件。
 * 两处用：每轮留底先留一份（./turn-files.ts），P4 项目里跑之前签出要盖掉的、跑完把删除和改名登记进去（./p4-gone.ts）。
 * 只认命令里写明的；脚本里删的（python 的 os.remove、构建脚本）、重定向写的（`> a.txt`）看不出来
 */
import { readdir, stat } from 'node:fs/promises'
import path from 'node:path'
import { globMatch } from '../../shared/hooks/defs.ts'
import type { ShellCommand } from '../../shared/shell/commands.ts'
import { deletionOf } from '../../shared/shell/deletions.ts'
import { skipped } from '../turn/keep/commands.ts'
import { relIn } from '../turn/keep/ledger.ts'
import { dirsAt, resolveSearchPath } from './shell-dirs.ts'
import { COPIES, copyArgs } from './shell-write-targets.ts'

/** 一条命令整个删掉、挪走目录时，最多看这么多个文件 */
const LOOK_MAX = 1_000

/** 改名、移动一个文件或一个目录（绝对路径） */
export interface FileMove {
  from: string
  to: string
  dir: boolean
  /** 同一条命令里先建了去处的目录（`mkdir b && mv a.txt b/`）：跑之前看不出 to 是新名字还是目录，跑完以后它是目录就落在这里 */
  within?: string
}

export interface CommandFiles {
  /** 会动到的全部文件：要删的、要挪的、要盖掉的、挪过去的新位置 */
  files: string[]
  /** 要删的，跑之前都在 */
  gone: string[]
  moves: FileMove[]
  /** 复制、改名会盖掉的，跑之前都在 */
  over: string[]
  /** `sed -i` 这类点了名直接改的，跑之前都在 */
  edited: string[]
}

/** 改名、复制的写法：最后一个参数是去处。ren / rename-item 的新名字是相对原来那个目录的 */
const MOVES = /^(mv|move|move-item|mi|ren|rename|rename-item|rni)$/
const RENAMES = /^(ren|rename|rename-item|rni)$/
/** 直接改参数里点名的文件；哪个参数是文件看磁盘上有没有 */
const inPlace = (c: ShellCommand) =>
  /^(set-content|add-content|clear-content|out-file|tee|tee-object)$/.test(c.prog) ||
  (/^(sed|gsed|perl)$/.test(c.prog) && c.args.some((a) => /^-[nErsuzplaw0]*i|^--in-place/.test(a)))
const MAKES_DIR = /^(mkdir|md|new-item|ni)$/

/**
 * 这几条命令要动的文件，都在项目目录里；目录算里面的文件。
 * 经版本管理删的、改名的（p4 delete、p4 move、svn mv）只算进 files：它们自己登记过了。
 * start 是命令开始跑的目录，不写就是项目目录
 */
export async function commandFiles(cwd: string, cmds: ShellCommand[], start = cwd): Promise<CommandFiles> {
  const out = new Set<string>()
  const gone = new Set<string>()
  const moved: FileMove[] = []
  const add = (f: string) => void (relIn(cwd, f) && out.size < LOOK_MAX && out.add(f))
  const over = new Set<string>()
  const edited = new Set<string>()
  const cover = async (f: string, set = over) => {
    if (!relIn(cwd, f) || set.size >= LOOK_MAX || !(await isFile(f))) return
    set.add(f)
    add(f)
  }
  const makesDir = cmds.some((c) => MAKES_DIR.test(c.prog))
  for (const c of cmds) {
    if (c.guess || c.opaque) continue
    const sub = c.sub?.sub ?? ''
    const vcsMove = /^(p4|svn)$/.test(c.prog) && /^(move|mv|rename|ren)$/.test(sub)
    const moves = vcsMove || MOVES.test(c.prog)
    const del = deletionOf(c)
    if (inPlace(c)) {
      for (const a of c.args.filter((x) => !x.startsWith('-')))
        for (const one of await pointed(cwd, resolveSearchPath(dirsAt(start, c).at(-1)!, a)))
          await cover(one.abs, edited)
      continue
    }
    const args = copyArgs(vcsMove ? c.sub!.args : c.args)
    if (!del?.targets.length && !((moves || COPIES.test(c.prog)) && args.to && args.from.length)) continue
    for (const dir of dirsAt(start, c)) {
      for (const t of del?.targets ?? [])
        for (const f of await filesAt(cwd, resolveSearchPath(dir, t))) {
          add(f)
          if (!del?.vcs) gone.add(f)
        }
      if (del?.targets.length) continue
      const from = args.from.map((a) => resolveSearchPath(dir, a))
      const to = resolveSearchPath(RENAMES.test(c.prog) ? path.dirname(from[0]) : dir, args.to!)
      const into = await isDir(to)
      // Linux 的 rename 's/a/b/' 文件…、rename .htm .html 文件… 不是「旧名 新名」，认不出改成了什么
      const plain = moves && !vcsMove && (!RENAMES.test(c.prog) || from.length === 1)
      for (const src of from) {
        const found = await pointed(cwd, src)
        // 来源在项目外、或者同一条命令里才生成出来（`python gen.py > new.lua && mv new.lua a.lua`）：去处照样算得出
        if (!found.length && !vcsMove && !/[*?]/.test(src)) await cover(into ? path.join(to, path.basename(src)) : to)
        for (const one of found) {
          const base = path.basename(one.abs)
          // 通配符（`mv a/*.txt b/`）的每个文件各落在去处下面
          const dest = into || /[*?]/.test(src) ? path.join(to, base) : to
          const within = dest === to && makesDir ? path.join(to, base) : undefined
          if (plain && relIn(cwd, one.abs))
            moved.push({ from: one.abs, to: dest, dir: one.dir, ...(within ? { within } : {}) })
          for (const f of one.dir ? await filesAt(cwd, one.abs) : [one.abs]) {
            if (moves) add(f)
            for (const d of within ? [dest, within] : [dest]) {
              const at = path.join(d, path.relative(one.abs, f))
              add(at)
              if (!vcsMove) await cover(at)
            }
          }
        }
      }
    }
  }
  return { files: [...out], gone: [...gone], moves: moved, over: [...over], edited: [...edited] }
}

const isDir = (f: string) =>
  stat(f).then(
    (s) => s.isDirectory(),
    () => false,
  )

const isFile = (f: string) =>
  stat(f).then(
    (s) => s.isFile(),
    () => false,
  )

/** 一个参数指的是哪几个：文件或目录本身；最后一段带通配符的按名字挑出来的那几个 */
async function pointed(cwd: string, abs: string): Promise<{ abs: string; dir: boolean }[]> {
  if (!relIn(cwd, abs)) return []
  const name = path.basename(abs)
  if (/[*?]/.test(path.dirname(abs))) return []
  if (!/[*?]/.test(name)) {
    const st = await stat(abs).catch(() => null)
    return st ? [{ abs, dir: st.isDirectory() }] : []
  }
  const list = await readdir(path.dirname(abs), { withFileTypes: true }).catch(() => [])
  return list
    .filter((e) => globMatch(name, e.name) && (e.isFile() || e.isDirectory()))
    .map((e) => ({ abs: path.join(path.dirname(abs), e.name), dir: e.isDirectory() }))
}

/** 一个参数指的是哪些文件：目录里的全部（生成物、依赖这类目录不看） */
async function filesAt(cwd: string, abs: string): Promise<string[]> {
  const skip = (dir: string) => skipped(`${relIn(cwd, dir)}/x`)
  const out: string[] = []
  const queue: string[] = []
  for (const x of await pointed(cwd, abs))
    if (!x.dir) out.push(x.abs)
    // 点名的目录不管叫什么都看；通配符挑出来的照样跳过
    else if (x.abs === abs || !skip(x.abs)) queue.push(x.abs)
  while (queue.length && out.length < LOOK_MAX) {
    const dir = queue.shift()!
    for (const e of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
      const f = path.join(dir, e.name)
      if (e.isFile()) out.push(f)
      else if (e.isDirectory() && !skip(f)) queue.push(f)
    }
  }
  return out.slice(0, LOOK_MAX)
}
