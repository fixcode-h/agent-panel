/**
 * 读磁盘：一层（readLevel）和整棵（buildTree）。只 readdir，不读文件内容、不 stat 文件；
 * 符号链接和 junction 一律不跟（跟出去会进项目外、绕回来成环，和 server/files.ts 的 walk 一致）
 */
import { readdir, stat } from 'node:fs/promises'
import path from 'node:path'
import { skipDir, type SkipRule } from '../../shared/file-index/rules.ts'
import type { DirRec, NameTable, TableDelta } from '../../shared/file-index/table.ts'

/**
 * 同时读的目录数：太多会把 Node 的文件线程池（默认 4 个线程）长时间占满，面板别的读写（页面文件、数据）
 * 都排在后面，整个面板变慢（用户 2026-11-23 建引擎索引时反馈）；8 个在 19 万文件上和 32 个差不多快
 */
export const WALK_CONCURRENCY = 8

export interface Level {
  mtime: number
  files: string[]
  subdirs: string[]
}

/** 额外的跳过判断（Git 的 .gitignore 忽略的路径），rel 是相对根目录的路径 */
export type ExtraSkip = (rel: string, isDir: boolean) => boolean

export const joinRel = (dir: string, name: string) => (dir ? `${dir}/${name}` : name)

/** 读一层；目录没了返回 undefined */
export async function readLevel(
  root: string,
  rel: string,
  rule: SkipRule,
  extra?: ExtraSkip,
): Promise<Level | undefined> {
  const abs = rel ? path.join(root, rel) : root
  const [st, ents] = await Promise.all([
    stat(abs).catch(() => null),
    readdir(abs, { withFileTypes: true }).catch(() => null),
  ])
  if (!st?.isDirectory() || !ents) return undefined
  const files: string[] = []
  const subdirs: string[] = []
  for (const e of ents) {
    const r = joinRel(rel, e.name)
    if (e.isDirectory()) {
      if (!skipDir(rule, e.name, r) && !extra?.(r, true)) subdirs.push(e.name)
    } else if (e.isFile()) {
      if (!extra?.(r, false)) files.push(e.name)
    }
    // 链接、设备文件不收
  }
  return { mtime: st.mtimeMs, files, subdirs }
}

/**
 * 从 start（默认根目录）往下把整棵读进 table：读一层、放进去、再读新出现的子目录。
 * 返回增删（第一次建时全是新增）；onProgress 每读完 500 个目录报一次
 */
export async function readTree(
  table: NameTable,
  root: string,
  rule: SkipRule,
  opts: {
    start?: string[]
    extra?: ExtraSkip
    onProgress?: (dirs: number, files: number) => void
    /** 停掉：不再读新的目录，正在读的那几个回来也不放进表（索引关掉时用，见 IndexUnit.close） */
    signal?: AbortSignal
    /** 第一次整份建时不记增删：几十万条路径只为了扔掉，大目录（引擎）上白占几百兆 */
    noDelta?: boolean
  } = {},
): Promise<TableDelta> {
  // 取队头用下标不用 shift()：几十万项的数组每次 shift 都整段搬移，核对整个大项目时是平方级（用户 2026-12-03 卡在 0）
  const queue = [...(opts.start ?? [''])]
  let head = 0
  const delta: TableDelta = { added: [], removed: [] }
  let active = 0
  let dirs = 0
  let files = 0
  await new Promise<void>((resolve) => {
    const pump = () => {
      if (opts.signal?.aborted) head = queue.length
      while (active < WALK_CONCURRENCY && head < queue.length) {
        const rel = queue[head++]
        active++
        void readLevel(root, rel, rule, opts.extra)
          .then((lv) => {
            if (opts.signal?.aborted) return
            if (!lv) {
              for (const f of table.removeDir(rel)) delta.removed.push(f)
              return
            }
            const d = table.setDir(rel, lv.mtime, lv.files, lv.subdirs)
            if (!opts.noDelta) {
              for (const f of d.added) delta.added.push(f)
              for (const f of d.removed) delta.removed.push(f)
            }
            queue.push(...d.newDirs)
            dirs++
            files += lv.files.length
            if (dirs % 500 === 0) opts.onProgress?.(dirs, files)
          })
          .catch(() => {})
          .finally(() => {
            active--
            if (head >= queue.length && !active) resolve()
            else pump()
          })
      }
      if (head >= queue.length && !active) resolve()
    }
    pump()
  })
  opts.onProgress?.(dirs, files)
  return delta
}

/**
 * 目录核对（设计稿 5.4）：对每个已知目录 stat 一次，修改时间变了的重读这一层（新子目录接着往下读）。
 * 增删改名都会改所在目录的修改时间；只改内容不会，但内容和文件名索引无关。under 给了只核对这棵子树。
 *
 * 父目录列着、表里却没有的子目录也读：盘上可能是半份（写盘要好几秒，这时正好有新目录读进来，没来得及再写一次就关掉、
 * 断电），父目录的修改时间已经是新的，只比时间永远补不上，那个文件夹就一直找不到
 */
export async function verifyTree(
  table: NameTable,
  root: string,
  rule: SkipRule,
  opts: {
    under?: string
    extra?: ExtraSkip
    limit?: number
    /** 停掉：还没核对的目录不再 stat，也不再重读（同 readTree） */
    signal?: AbortSignal
    /** 进度：已做的步数 / 总步数（stat 每个目录算一步，要重读的目录再各算一步）；整体核对时状态条按它画 */
    onProgress?: (done: number, total: number) => void
  } = {},
): Promise<TableDelta & { checked: number; changedDirs: number }> {
  const under = opts.under?.replace(/^\/+|\/+$/g, '') ?? ''
  const list = dirsToCheck(table, under, opts.limit)
  const stale: string[] = []
  {
    // 固定几个并发一直拉活（以前一批 16 个等最慢的那个，几十万个目录的引擎根核对一遍要好几分钟）；
    // 并发数理由同 WALK_CONCURRENCY：别把 Node 的文件线程池长时间占满
    let next = 0
    const worker = async () => {
      while (next < list.length && !opts.signal?.aborted) {
        const d = list[next++]
        const s = await stat(d.rel ? path.join(root, d.rel) : root).catch(() => null)
        if (!s || s.mtimeMs !== d.mtime) stale.push(d.rel)
        // 只取一层（给了 limit）时不补：要马上回答，不能等一整棵子树读完
        else if (!opts.limit)
          for (const sub of d.subdirs) if (!table.dir(joinRel(d.rel, sub))) stale.push(joinRel(d.rel, sub))
        if (next % 500 === 0) opts.onProgress?.(next, list.length)
      }
    }
    await Promise.all(Array.from({ length: Math.min(WALK_CONCURRENCY, list.length) }, worker))
  }
  // 核对的起点自己还没进表（新建的子目录）：也读一遍
  if (under && !table.dir(under)) stale.push(under)
  const base = list.length
  const total = base + stale.length
  opts.onProgress?.(base, total)
  const delta = stale.length
    ? await readTree(table, root, rule, {
        start: stale,
        extra: opts.extra,
        signal: opts.signal,
        onProgress: (dirs) => opts.onProgress?.(base + Math.min(dirs, stale.length), total),
      })
    : { added: [], removed: [] }
  return { ...delta, checked: list.length, changedDirs: stale.length }
}

/**
 * 要核对的目录：给了 under 时从这棵子树往下按层取（浅的在前），取够 limit 个就停。
 * 以前每次都把全部目录过一遍再挑：按文件夹取一层（limit 1）在 28 万个目录的项目上也要扫 28 万项、再排序
 */
function dirsToCheck(table: NameTable, under: string, limit?: number): DirRec[] {
  const max = limit ?? Infinity
  if (!under) {
    const all: DirRec[] = []
    for (const d of table.allDirs()) {
      if (all.length >= max) break
      all.push(d)
    }
    return all
  }
  const out: DirRec[] = []
  const first = table.dir(under)
  if (!first) return out
  const queue = [first]
  for (let i = 0; i < queue.length && out.length < max; i++) {
    const d = queue[i]
    out.push(d)
    for (const s of d.subdirs) {
      const c = table.dir(joinRel(d.rel, s))
      if (c) queue.push(c)
    }
  }
  return out
}
