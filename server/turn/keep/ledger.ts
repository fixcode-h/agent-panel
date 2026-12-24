/**
 * 没有 git 快照的项目怎么知道「这一轮改了哪些文件、改之前是什么」（ADR 0112）：
 * Agent 每次用编辑工具改文件，工具前钩子到了就把改之前的内容按字节留一份，工具后再留改完的（server/hooks/turn-files.ts 调）。
 *
 * 和 git 快照（../changes.ts）的不同：快照拍整个目录，谁改的要事后分；这里只记这个对话自己动手改的那几下，
 * 所以几个对话、子对话在同一个目录里同时改也不会串。口径尽量和快照一样：
 * - 用户发新消息开始的一轮重新记；子任务、工作流节点交回结果接着做的那一轮（carry），节点在空档里改的也算进来
 * - 一轮之中这个文件又被命令、用户动过（没有别的对话点名它）：算在这一轮里，和快照一样
 * - 别的对话在中间改过：各记各的，自己的那几下分成几步
 */
import { readFileSync, statSync } from 'node:fs'
import { readFile, stat } from 'node:fs/promises'
import path from 'node:path'
import { isBinary } from '../../exec/merge3.ts'
import { utf16Of } from '../../exec/unified.ts'
import { log } from '../../log.ts'
import { taskMap } from '../../runtime/task-state.ts'
import { queued } from '../queue.ts'
import {
  FILE_MAX,
  putBlob,
  readOpen,
  readSpan,
  readSpans,
  writeMark,
  writeOpen,
  writeSpan,
  type Manifest,
  type OpenManifest,
  type P4Was,
  type Snap,
  type Step,
} from './store.ts'

/** 还没收的这一轮。files 里每个文件的最后一步是正在记的那一步，to 会跟着改 */
interface Book extends OpenManifest {
  /** 工具前到了、工具后还没到的文件：它可能还没写，别的对话先写完的话起点要跟着换 */
  busy: Set<string>
  /** CLI 报了要改、钩子却没到的文件：看到的那一刻磁盘上的内容（null 是没有这个文件，undefined 是读不了） */
  seen: Map<string, Buffer | null | undefined>
  /** 面板重启后从盘上接回来的，还没有新的一轮开始 */
  revived?: boolean
  /** 「跑过命令」已经写在盘上了：取过标记以后要重新写一次，时间才晚得过标记 */
  noted?: boolean
  saving: Promise<void>
}

const books = taskMap<Book>('turn-keep 这一轮的留底') // 运行时（task-state 登记，对话删掉时跟着清）：每次改动都落盘，重启后从盘上接回来
interface Touch {
  /** 空的是还没有对话改过它，只有面板撤销时写过 */
  task: string
  at: number
  opened?: boolean
  /** 那以后面板又替哪个对话撤过它：磁盘上现在的样子是撤完的，不是 task 改出来的 */
  undo?: { task: string; at: number }
}
/** 每个文件最后是哪个对话动的、什么时候（绝对路径）：一轮收尾时磁盘上的样子算不算自己的、命令改的是不是别人改的，看它 */
const touches = new Map<string, Touch>() // 模块状态：运行时，重启后那一轮分不清别的对话刚改的
const TOUCHES_MAX = 20_000
/** 钩子没到时先记着的内容最多这么多字节：正常情况下一份都不会留到最后 */
const SEEN_MAX = 32 * 1024 * 1024

/** 文件系统的时间戳比时钟粗，刚写的文件看上去会早几毫秒：拿修改时间和时钟比先后时留这么多余量 */
export const EARLY_MS = 50

const win = process.platform === 'win32'
export const absKey = (p: string) => {
  const s = path.resolve(p).replace(/\\/g, '/')
  return win ? s.toLowerCase() : s
}

/** 相对项目目录、正斜杠；项目外的、面板放临时文件的 .tmp/ 不记，返回空 */
export function relIn(dir: string, abs: string) {
  const r = path.relative(path.resolve(dir), path.resolve(dir, abs)).split(path.sep).join('/')
  return !r || r.startsWith('../') || r === '..' || path.isAbsolute(r) || /^\.(tmp|git)(\/|$)/.test(r) ? '' : r
}

/** Windows 上同一个文件大小写写法不同也是它 */
const slot = (b: Book, rel: string) =>
  win && !(rel in b.files) ? (Object.keys(b.files).find((k) => k.toLowerCase() === rel.toLowerCase()) ?? rel) : rel

let clock = 0 // 模块状态：运行时，只为了时间戳不重复
/** 时间戳，只增不重：按它判断哪一步在标记之后 */
const tick = () => new Date((clock = Math.max(Date.now(), clock + 1))).toISOString()

/** opened：P4 里是面板替某个对话签出的，不是用户自己打开的 */
const touch = (abs: string, task: string, opened = touches.get(absKey(abs))?.opened) =>
  setTouch(absKey(abs), { task, at: Date.now(), ...(opened ? { opened } : {}) })
function setTouch(k: string, t: Touch) {
  touches.delete(k)
  touches.set(k, t)
  if (touches.size > TOUCHES_MAX) for (const old of [...touches.keys()].slice(0, TOUCHES_MAX / 2)) touches.delete(old)
}
/** 最后动它的是别的对话（since 之后的才算；它还没报改完的，多半正在写，也算） */
export function touchedByOther(abs: string, taskId: string, since = 0) {
  const t = touches.get(absKey(abs))
  if (t?.undo && t.undo.task !== taskId && t.undo.at >= since) return true
  return !!t?.task && t.task !== taskId && (t.at >= since || !waitingOn(abs, taskId).next().done)
}

/** 最后动它的对话；面板重启前的、没有对话动过的不知道 */
export const lastTouch = (abs: string) => touches.get(absKey(abs))?.task || undefined

export const sameSnap = (a: Snap, b: Snap) =>
  'h' in a && 'h' in b
    ? a.h === b.h
    : 'gone' in a && 'gone' in b
      ? true
      : 'why' in a && 'why' in b && a.size === b.size && a.mtime === b.mtime

/** 二进制不留底；带标记的 UTF-16 里也有 NUL，但它是文本（UE 的 .ini 常见） */
export const keepable = (b: Buffer) => !!utf16Of(b) || !isBinary(b)

/** 磁盘上现在的样子，能留底的顺手存一份；是目录返回 undefined */
export async function takeSnap(taskId: string, abs: string): Promise<Snap | undefined> {
  const st = await stat(abs).catch((e: NodeJS.ErrnoException) => {
    if (e.code === 'ENOENT' || e.code === 'ENOTDIR') return null
    throw e
  })
  if (!st) return { gone: true }
  if (!st.isFile()) return undefined
  const none = (why: 'binary' | 'large' | 'full'): Snap => ({ why, size: st.size, mtime: st.mtimeMs })
  if (st.size > FILE_MAX) return none('large')
  const buf = await readFile(abs)
  if (!keepable(buf)) return none('binary')
  const h = await putBlob(taskId, buf)
  return h ? { h, mode: st.mode & 0o777 } : none('full')
}

const fresh = (dir: string, open: boolean): Book => ({
  v: 1,
  id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
  dir: path.resolve(dir),
  at: tick(),
  files: {},
  open,
  busy: new Set(),
  seen: new Map(),
  saving: Promise.resolve(),
})

/** 写回 open.json：一份接一份地写，后写的一定是新的 */
function persist(taskId: string, b: Book) {
  b.saving = b.saving.then(async () => {
    const { v, id, dir, at, files, open, ran, unsure } = b
    await writeOpen(taskId, { v, id, dir, at, files, open, ran, unsure }).catch((e) =>
      log.warn('task', '每轮留底写不进数据目录', { task: taskId, error: (e as Error).message }),
    )
  })
  return b.saving
}

/** 这个对话正在记的那一份；面板重启过就从盘上接回来，从来没开过返回 undefined（git 项目、聊天） */
async function bookOf(taskId: string): Promise<Book | undefined> {
  const had = books.get(taskId)
  if (had) return had
  const got = await readOpen(taskId)
  if (!got) return undefined
  // 重启前跑过的命令改了什么没查成，也没法再查
  const { ran, ...r } = got
  const b: Book = { ...r, busy: new Set(), seen: new Map(), revived: true, saving: Promise.resolve() }
  if (ran) b.unsure = later(r.unsure, ran)
  books.set(taskId, b)
  return b
}

const later = (a: string | undefined, b: string) => (a && a > b ? a : b)
/** 盘上有要盖掉、要接着留的东西 */
const dirty = (b: Book) => !!(Object.keys(b.files).length || b.ran || b.unsure)

/**
 * 一轮开始。carry：接着上一轮做，两轮之间节点、子任务改的一起算进来；否则重新记。
 * 重启前那一轮还开着的，和 git 快照一样接着它记
 */
export function openKept(taskId: string, dir: string, carry: boolean) {
  return queued(taskId, async () => {
    const had = await bookOf(taskId)
    if (had && had.dir === path.resolve(dir) && (carry || (had.revived && had.open))) {
      had.open = true
      delete had.revived
      return
    }
    const b = fresh(dir, true)
    books.set(taskId, b)
    if (!had || !dirty(had)) return
    // 没人来收的那份（两轮之间节点、子任务改的）不进这一轮的卡片，但「评审之后又改了什么」要看得到：单独存成一段
    await settle(taskId, had)
    const left = changedFiles(had.files)
    if (Object.keys(left).length || had.unsure)
      await writeSpan(taskId, { v: 1, id: had.id, dir: had.dir, at: had.at, files: left, unsure: had.unsure })
    // 盘上还留着没收的那份：盖掉，不然下次重启会把它当成这一轮接上
    await persist(taskId, b)
  })
}

/** 同一个文件上，工具前到了、工具后还没到的别的对话 */
function* waitingOn(abs: string, except: string) {
  const k = absKey(abs)
  for (const [id, b] of books) {
    if (id === except) continue
    for (const rel of b.busy) if (absKey(path.join(b.dir, rel)) === k) yield { id, b, rel }
  }
}

/** 本来就打开着，但那是面板替别的对话（或者上一轮）签出的：也按面板签出的记。两个对话先后都撤了，才收得回去 */
const panelOpened = (abs: string, p4?: P4Was) =>
  p4 === 'open' && touches.get(absKey(abs))?.opened ? ('edit' as const) : p4

export interface KeepTarget {
  abs: string
  p4?: P4Was
}

/**
 * 工具前：把要改的文件现在的内容留一份。读不了、存不下只少一份留底，不拦这次改动。
 * 返回这个对话有没有在记：工作流运行是单独的任务，没有改动卡片、从不开始一轮，只登记这几个文件是它动的，
 * 免得算到同一个目录里别的对话头上
 */
export function keepBefore(taskId: string, files: KeepTarget[]): Promise<boolean> {
  return queued(taskId, async () => {
    const b = await bookOf(taskId)
    if (!b) {
      for (const { abs } of files) touch(abs, taskId)
      return false
    }
    let changed = false
    for (const { abs, p4 } of files) {
      const r = relIn(b.dir, abs)
      if (!r) continue
      const rel = slot(b, r)
      const now = await takeSnap(taskId, abs).catch((e) => noteFail(taskId, rel, e))
      if (!now) continue
      const other = touchedByOther(abs, taskId)
      // 别的对话写完了、它的工具后还没到：现在这份就是它改完的样子，先替它记上
      for (const w of waitingOn(abs, taskId))
        if (other) {
          const last = w.b.files[w.rel]?.steps.at(-1)
          const theirs = last && (await takeSnap(w.id, abs).catch(() => undefined))
          if (theirs) last.to = theirs
        }
      const was = panelOpened(abs, p4)
      const e = (b.files[rel] ??= { steps: [] })
      // 先被命令删掉、挪走（那时没问 P4）、又写出来的：第二次才知道是面板打开的
      e.p4 ??= was
      const last = e.steps.at(-1)
      const step = (): Step => ({ at: tick(), from: now, to: now, ...(other ? { other } : {}) })
      if (!last) e.steps.push(step())
      else if (!sameSnap(last.to, now)) {
        if (!other) last.to = now
        else if (sameSnap(last.from, last.to)) Object.assign(last, { from: now, to: now, other })
        else e.steps.push(step())
      }
      b.busy.add(rel)
      b.seen.delete(rel)
      touch(abs, taskId, was && was === 'edit')
      changed = true
    }
    if (changed) await persist(taskId, b)
    return true
  })
}

/** 工具后：记下改完的内容。was 是跑完才知道的「动它之前在 P4 里是什么样」（命令删掉、改名的那些），工具前已经知道的以那时为准 */
export function keepAfter(
  taskId: string,
  files: string[],
  was: (abs: string) => { p4?: P4Was; cl?: string } = () => ({}),
) {
  return queued(taskId, async () => {
    const b = files.length ? await bookOf(taskId) : undefined
    if (!b) return files.forEach((abs) => touch(abs, taskId))
    let changed = false
    for (const abs of files) {
      const r = relIn(b.dir, abs)
      const rel = r && slot(b, r)
      const file = rel ? b.files[rel] : undefined
      const last = file?.steps.at(-1)
      if (!rel || !file || !last) continue
      const { p4, cl } = was(abs)
      const before = panelOpened(abs, p4)
      if (before) file.p4 ??= before
      if (cl) file.cl ??= cl
      const now = await takeSnap(taskId, abs).catch((e) => noteFail(taskId, rel, e))
      b.busy.delete(rel)
      if (!now) continue
      const wrote = !sameSnap(last.to, now)
      last.to = now
      touch(abs, taskId, before === 'edit' || undefined)
      changed = true
      if (wrote) await rebaseWaiting(abs, taskId)
    }
    if (changed) await persist(taskId, b)
  })
}

/** 别的对话已经拍过「改之前」、还没写（在等用户批准）：它会在现在这份上改，起点换成现在的，不然撤销它时会把这次的改动带走 */
async function rebaseWaiting(abs: string, taskId: string) {
  for (const w of waitingOn(abs, taskId)) {
    const step = w.b.files[w.rel]?.steps
    const last = step?.at(-1)
    const base = last && (await takeSnap(w.id, abs).catch(() => undefined))
    if (!base) continue
    if (sameSnap(last.from, last.to)) Object.assign(last, { from: base, to: base, other: true })
    else step!.push({ at: tick(), from: base, to: base, other: true })
    void persist(w.id, w.b)
  }
}

/**
 * 面板撤这个对话的改动时写了这个文件：同一个目录里别的对话可能正做到一半，收尾时不能把撤掉的那几行当成它改的——
 * 不然它的卡片上多出别人的行，撤它的时候又把已经撤掉的改动写回磁盘。最后是哪个对话改的不变，P4 分变更列表要看
 */
export async function touchedByUndo(taskId: string, abs: string) {
  const k = absKey(abs)
  setTouch(k, { ...(touches.get(k) ?? { task: '', at: 0 }), undo: { task: taskId, at: Date.now() } })
  await rebaseWaiting(abs, taskId)
}

function noteFail(taskId: string, file: string, e: unknown) {
  log.warn('task', '改文件前后留底失败', { task: taskId, file, error: (e as Error).message })
  return undefined
}

/**
 * CLI 报了一次改文件（runner 调，早于或同时于钩子）。钩子到了的不管；没到的先记下磁盘上现在的内容当退路：
 * 钩子没装（设置里按 CLI 关了、CLI 版本太老）、没触发时，收尾时能和 P4 的版本对上就照样能撤（./missed.ts）。
 * 要赶在 CLI 写之前读到，所以是同步读
 */
export function keepNamed(taskId: string, file: string) {
  const b = books.get(taskId)
  const r = b && relIn(b.dir, file)
  const rel = r && slot(b, r)
  if (!rel || b.files[rel] || b.seen.has(rel)) return
  b.seen.set(
    rel,
    readNow(path.join(b.dir, rel), SEEN_MAX - [...b.seen.values()].reduce((n, x) => n + (x?.length ?? 0), 0)),
  )
}

function readNow(abs: string, room: number): Buffer | null | undefined {
  try {
    const st = statSync(abs)
    return st.isFile() && st.size <= Math.min(FILE_MAX, room) ? readFileSync(abs) : undefined
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'ENOENT' ? null : undefined
  }
}

/** 把每个文件记到现在：最后动它的是自己（或不知道是谁）时，磁盘上现在的样子就是这一步的终点 */
async function settle(taskId: string, b: Book) {
  for (const [rel, f] of Object.entries(b.files)) {
    const abs = path.join(b.dir, rel)
    const last = f.steps.at(-1)
    if (!last || touchedByOther(abs, taskId)) continue
    const now = await takeSnap(taskId, abs).catch((e) => noteFail(taskId, rel, e))
    if (now) last.to = now
  }
}

/** 去掉没改成的那几步（被拒绝、改完又改回去的） */
function changedFiles(files: Manifest['files']): Manifest['files'] {
  const out: Manifest['files'] = {}
  for (const [rel, f] of Object.entries(files)) {
    const steps = f.steps.filter((s) => !sameSnap(s.from, s.to))
    if (steps.length) out[rel] = { ...f, steps }
  }
  return out
}

export interface ClosedTurn {
  span: Manifest
  /** 钩子没到的那几个文件：./missed.ts 看能不能补 */
  seen: Book['seen']
  /** 有动过、最后没改成的（改了又改回去、被拒绝）：不在 span 里，但这一轮记过它们 */
  back: boolean
}

/**
 * 一轮结束：收下这一轮，另起一份给两轮之间的改动。先把这一段写好再盖掉 open.json，中途退出也不会两头都没有。
 * 命令改的、钩子漏掉的在收完之后慢慢查（./turn.ts），不挡下一轮留底
 */
export function closeKept(taskId: string): Promise<ClosedTurn | undefined> {
  return queued(taskId, async () => {
    const b = await bookOf(taskId)
    if (!b?.open) return undefined
    await settle(taskId, b)
    const { id, at, unsure } = b
    const span: Manifest = { v: 1, id, dir: b.dir, at, end: tick(), files: changedFiles(b.files), unsure }
    const next = fresh(b.dir, false)
    // 命令改了什么还在查：查完（commandsDone）才去掉，这期间重启看得出漏了
    next.ran = b.ran
    books.set(taskId, next)
    const back = Object.keys(b.files).some((rel) => !span.files[rel])
    if (dirty(b)) {
      if (Object.keys(span.files).length || unsure || back) await writeSpan(taskId, span)
      await b.saving
      await persist(taskId, next)
    }
    return { span, seen: b.seen, back }
  })
}

/** 要跑一条会改东西的命令：先在盘上记一笔。取过标记之后再跑的要重新记，时间才晚得过那个标记 */
export function commandRan(taskId: string) {
  return queued(taskId, async () => {
    const b = await bookOf(taskId)
    if (!b || b.noted) return
    b.ran = tick()
    b.noted = true
    await persist(taskId, b)
  })
}

/** 上一轮的命令改了什么查完、写进那一段了；已经开了新的一轮、又跑过命令的不动 */
export function commandsDone(taskId: string) {
  return queued(taskId, async () => {
    const b = books.get(taskId)
    if (!b?.ran || b.noted) return
    delete b.ran
    await persist(taskId, b)
  })
}

/** 这个对话碰它们之前就在 P4 里打开着的（相对 dir）：别的对话或用户先打开的。面板替它签出、加进去过的不算 */
export function foundOpen(taskId: string, dir: string) {
  return queued(taskId, async () => {
    const out = new Set<string>()
    const own = new Set<string>()
    const b = await bookOf(taskId)
    for (const span of [...(await readSpans(taskId)), ...(b ? [b] : [])])
      if (span.dir === path.resolve(dir))
        for (const [rel, f] of Object.entries(span.files)) if (f.p4) (f.p4 === 'open' ? out : own).add(rel)
    for (const rel of own) out.delete(rel)
    return out
  })
}

/**
 * 这几段里的这几个文件用面板撤掉了：给那几步记上，以后不再算这个对话的改动。只看磁盘上的内容认不出来：
 * 撤完以后别的对话又改过同一个文件，现在的样子和改之前就对不上了
 */
export function markUndone(taskId: string, spans: string[], files: string[]) {
  return queued(taskId, async () => {
    for (const id of new Set(spans)) {
      const span = await readSpan(taskId, id)
      const steps = files.flatMap((f) => span?.files[f]?.steps ?? [])
      if (!span || steps.every((s) => s.undone)) continue
      for (const s of steps) s.undone = true
      await writeSpan(taskId, span)
    }
  })
}

/**
 * 这个对话改完（after 那一步）以后，第一个接着改它的对话动手之前文件是什么样：用户在两边之间自己改过的看得出来。
 * 只看内存里有的对话（面板重启后还没开过的不在），没有就返回 undefined。
 * 返回查的函数：一次要问几百个文件，别的对话的记录第一次问到时读一遍，之后不再读盘
 */
export function takenOver(taskId: string, dir: string) {
  let read: Promise<Map<string, Step[]>> | undefined
  return async (abs: string, after: string): Promise<Snap | undefined> => {
    let first: Step | undefined
    for (const s of (await (read ??= othersSteps(taskId, dir))).get(absKey(abs)) ?? [])
      if (s.at > after && (!first || s.at < first.at)) first = s
    return first?.from
  }
}

/** 别的对话在 dir 里（项目目录套着的也算）改过的每个文件的每一步 */
async function othersSteps(taskId: string, dir: string) {
  const out = new Map<string, Step[]>()
  const here = `${absKey(dir)}/`
  for (const [id, b] of books) {
    const there = `${absKey(b.dir)}/`
    if (id === taskId || !(there.startsWith(here) || here.startsWith(there))) continue
    for (const span of [...(await readSpans(id)), b])
      for (const [f, { steps }] of Object.entries(span.files)) {
        const k = absKey(path.join(span.dir, f))
        const had = out.get(k)
        if (had) had.push(...steps)
        else out.set(k, [...steps])
      }
  }
  return out
}

/** 正在记的是哪一轮：每收一轮就换一个，没在留底返回 undefined。按轮记的东西（P4 里哪些文件签出过）看它换没换 */
export const keptTurnId = (taskId: string) => books.get(taskId)?.id

const MARK = /^keep:([\w-]+)@(.+)$/
/** 标记写成 `keep:<对话 id>@<时间>`，存在评审那一步的 snapshot 上；不是这种写法的（git 快照、旧记录）返回 undefined */
export const parseMark = (mark: string) => {
  const m = MARK.exec(mark)
  return m ? { taskId: m[1], at: m[2] } : undefined
}

/** 正在记的每个文件从这一刻另起一步，后面的改动不再和前面的合在一起。返回现在各是什么样 */
function restep(b: Book) {
  const files: Record<string, Snap> = {}
  for (const [rel, f] of Object.entries(b.files)) {
    const last = f.steps.at(-1)
    if (!last) continue
    if (!sameSnap(last.from, last.to)) f.steps.push({ at: tick(), from: last.to, to: last.to })
    else last.at = tick()
    files[rel] = last.to
  }
  return files
}

/**
 * 父对话验收了（at 是记在对话上的那个时间）：之后「验收以后又改了什么」按步子的时间认。
 * 子对话这一轮可能还没结束，不断开的话它接着改同一个文件会合进验收之前那一步，看着像没改过
 */
export function cutKept(taskId: string, at: string) {
  return queued(taskId, async () => {
    const b = await bookOf(taskId)
    if (!b || !Object.keys(b.files).length) return
    await settle(taskId, b)
    // 时间戳要晚过 at：同一毫秒里的会被当成验收之前的
    clock = Math.max(clock, Date.parse(at) || 0)
    restep(b)
    await persist(taskId, b)
  })
}

/**
 * 记一个标记：派评审时记下「这一刻」这个对话改过的文件各是什么样，之后只看新改的（./since.ts）。
 * 正在记的文件从这里另起一步，后面的改动不再和前面的合在一起；more 是另外要记的（以前几轮改过的、命令改的，相对项目目录）。
 * 和改文件前后的留底排同一条队：拍到一半不会插进来一次改动。这个对话没在留底时返回 undefined
 */
export function markKept(taskId: string, vcs = '', more: Iterable<string> = []) {
  return queued(taskId, async () => {
    const b = await bookOf(taskId)
    if (!b) return undefined
    await settle(taskId, b)
    const at = tick()
    const files = restep(b)
    b.noted = false
    for (const f of more) {
      const rel = slot(b, f)
      const now = rel in files ? undefined : await takeSnap(taskId, path.join(b.dir, rel))
      if (now) files[rel] = now
    }
    await writeMark(taskId, { v: 1, at, dir: b.dir, vcs, files })
    if (dirty(b)) await persist(taskId, b)
    return { mark: `keep:${taskId}@${at}`, files: Object.keys(files) }
  })
}

/**
 * 这个对话在 dir 里、某一刻之后改的每一步，按先后；unsure 是到哪一刻为止说不全。没在留底返回 undefined。
 * all：这一轮里动过、现在又和改之前一样的也要
 */
export function stepsSince(taskId: string, dir: string, at: string, all = false) {
  return queued(taskId, async () => {
    const b = await bookOf(taskId)
    if (!b) return undefined
    await settle(taskId, b)
    const steps = new Map<string, Step[]>()
    let unsure: string | undefined
    const root = path.resolve(dir)
    for (const span of [...(await readSpans(taskId)), { ...b, files: all ? b.files : changedFiles(b.files) }]) {
      if (span.dir !== root) continue
      if (span.unsure) unsure = later(unsure, span.unsure)
      for (const [rel, f] of Object.entries(span.files)) {
        const after = f.steps.filter((s) => s.at > at)
        if (after.length) steps.set(rel, [...(steps.get(rel) ?? []), ...after])
      }
    }
    return { steps, unsure }
  })
}
