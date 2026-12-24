/**
 * 没有 git 快照的项目（P4、SVN、没有版本管理）：某次评审之后这个对话又改了什么（ADR 0112「给增量评审留的接口」）。
 * 派评审时记一个标记（markReview）：那一刻这个对话改过的文件各是什么样；之后拿现在磁盘上的和它比（keptSince）。
 * 收尾门禁和复看的差异用的是同一份结果，都经 server/exec/review-since.ts 来取，和 git 项目一条路。
 *
 * 哪些算又改了：
 * - 编辑工具改的、命令里看得出要动哪个文件的：两头都有留底，看得到增量；
 * - 评审时已经改过的文件，之后被脚本、sed、用户又动了：评审那一刻的样子留着，同样看得到增量；
 * - 别的文件被命令改了：不知道改之前什么样，whole 写原因，整份再看。P4 里只算签出着的、和库里不一样的，
 *   没 add 的新文件多半是编译、测试的产物，加进 P4 才算；SVN、没有版本管理的分不出来，看得到的都算；
 * - 别的对话在同一个目录里改的不算；改了又改回评审时那样的不算；P4 里已经提交、同步过，和库里一样了的不算，
 *   没提交、直接还原掉的（p4 revert）算：评审看过的那段代码没有了。
 * 接不上的（留底清掉了、对话分叉出来的、面板中途重启漏了一段命令）返回 lost 和原因：退回看整份，不能当成没改
 */
import path from 'node:path'
import type { Task } from '../../../shared/schema.ts'
import type { KeepWhy } from '../../../shared/turn/unkept.ts'
import { countLines, unifiedDiff } from '../../exec/unified.ts'
import { ownFiles, rel as relOf, undoneFiles } from '../../own-changes.ts'
import { detectVcs } from '../../vcs/detect.ts'
import { commandFiles, peekCommands, type CommandFile } from './commands.ts'
import { markKept, parseMark, sameSnap, stepsSince, takenOver, takeSnap, touchedByOther } from './ledger.ts'
import { p4Pending } from './p4-pending.ts'
import { kept as hasBoth, snapBytes } from './read.ts'
import { readMark, type Snap, type Step } from './store.ts'
import { settleKeptTurn } from './turn.ts'

export type SinceTask = Pick<Task, 'id' | 'messages' | 'changes'>

/** 连着的一段改动：两头的内容都有 */
interface Piece {
  from: Snap
  to: Snap
}
export interface KeptChange {
  path: string
  add: number
  del: number
  /** 看不到增量，为什么：这个文件要整份再看 */
  whole?: KeepWhy
  /** 只知道是命令或用户改的（没有工具前后的留底） */
  loose?: boolean
  /** 看得到增量的：中间别的对话也改过时分成几段，只留这个对话自己的 */
  pieces: Piece[]
}
/** blind：问不到 P4，没签出、也没写在命令里的可能漏了（本机没有能用的 p4 时一直是这样，不能因此每次都退回整份） */
export type KeptSince = { files: KeptChange[]; blind?: boolean } | { lost: string }

/** 这一轮还没完：命令改了什么还没记进消息，现在查一次 */
async function commandsNow(taskId: string) {
  const ran = peekCommands(taskId)
  return ran ? commandFiles(ran, (abs, at) => touchedByOther(abs, taskId, at)) : NO_COMMANDS
}
const NO_COMMANDS: Awaited<ReturnType<typeof commandFiles>> = { files: [], unsure: false, cut: false }

/** 编辑工具写过的文件（相对 dir）：新建了没 add 的也是它的代码，不按「命令产物」筛掉 */
function handmade(task: SinceTask, dir: string) {
  const out = new Set((task.changes ?? []).map((c) => c.path))
  for (const m of task.messages)
    for (const x of m.tools ?? []) if (x.kind === 'edit' && x.label) out.add(relOf(dir, x.label.trim()))
  return out
}

/** 命令新建的程序、压缩包这类：编译、打包的产物，不是要评审的改动 */
const product = (pieces: Piece[]) => pieces.length > 0 && pieces.every((p) => 'gone' in p.from && 'why' in p.to)

/**
 * 不是编辑工具改的那些里哪些算数。P4 里签出着的、和库里不一样的算，没 add 的新文件不算（编辑工具写的除外），
 * since 之后提交过、同步过、和库里一样了的也不算（把改动退回去了的算）；不是 P4 的、问不到的都算
 */
async function countable(dir: string, vcs: string, files: string[], hand?: Set<string>, since = 0) {
  const st = vcs === 'p4' && files.length ? await p4Pending(dir, files, since) : undefined
  return (rel: string) => {
    const s = st?.get(rel)
    return !st || s === 'opened' || s === 'differs' || s === 'back' || (s === 'unknown' && !!hand?.has(rel))
  }
}

/**
 * 派评审时调：记下这一刻。files 是第一次评审要看的（这个对话改过的，连这一轮命令刚改的）。
 * 这个对话没在留底（没有项目目录）时返回 undefined
 */
export async function markReview(task: SinceTask, dir: string) {
  // 上一轮的命令改了什么可能还在查：没查完就拍，会当成评审之后才改的
  await settleKeptTurn(task.id)
  const { vcs } = await detectVcs(dir).catch(() => ({ vcs: 'none' }))
  const own = ownFiles(task, dir)
  const cmd = (await commandsNow(task.id)).files.map((f) => f.rel)
  const r = await markKept(task.id, vcs, [...own, ...cmd])
  if (!r) return undefined
  const loose = cmd.filter((f) => !own.has(f))
  const ok = await countable(dir, vcs, loose)
  return { mark: r.mark, files: [...new Set([...own, ...r.files.filter((f) => !loose.includes(f) || ok(f))])] }
}

/** 最后一截到哪为止：now 是现在磁盘上的；other 是之后别的对话又改过，那就只算到自己那一步，它动手之前什么样问 taken */
interface End {
  abs: string
  now: Snap
  other: boolean
  taken: ReturnType<typeof takenOver>
}

/**
 * 从 from 起一步步接到现在；别的对话改的那几段空档不算进来，说不清是谁改的（用户、脚本）算。
 * 用面板撤掉的那几步不算。用命令、编辑器自己改回去的靠内容认：两头一样就没有这一段；用户改回去、别的对话接着又改的，
 * 看那个对话动手之前文件是什么样
 */
async function piecesOf(from: Snap | undefined, steps: Step[], end: End): Promise<Piece[]> {
  const first = from ?? steps[0]?.from
  if (!first) return []
  /** 按别的对话改过的地方断开的几截 */
  const runs: { start: Snap; steps: Step[] }[] = [{ start: first, steps: [] }]
  let cur = first
  for (const s of steps) {
    if (s.other && !sameSnap(cur, s.from)) runs.push({ start: s.from, steps: [] })
    runs.at(-1)!.steps.push(s)
    cur = s.to
  }
  const out: Piece[] = []
  const push = (a: Snap, b: Snap) => {
    if (!sameSnap(a, b)) out.push({ from: a, to: b })
  }
  for (const r of runs) {
    const live = r.steps.filter((s) => !s.undone)
    if (r === runs.at(-1) && !end.other) {
      // 现在的样子就是这一截的结果：撤了一部分的，正好是剩下的。全撤了的，只在有起点（评审看过的那份）时要看它还在不在
      if (live.length || (from && r === runs[0])) push(r.start, end.now)
      continue
    }
    if (!live.length) continue
    const back = await end.taken(end.abs, r.steps.at(-1)!.at)
    if (back && sameSnap(back, r.start)) continue
    if (live.length === r.steps.length) push(r.start, r.steps.at(-1)!.to)
    else for (const x of joined(live)) push(x.from, x.to)
  }
  return out
}

/** 中间撤掉了几步，剩下的前后还接得上的合成一段 */
function joined(steps: Step[]): Piece[] {
  const out: Piece[] = []
  for (const { from, to } of steps) {
    const last = out.at(-1)
    if (last && sameSnap(last.to, from)) last.to = to
    else out.push({ from, to })
  }
  return out
}

const isCommand = (s: Step) => 'why' in s.from && s.from.why === 'command'
const whyOf = (p: Piece) => ('why' in p.from ? p.from.why : 'why' in p.to ? p.to.why : undefined)

async function changeOf(owner: string, rel: string, pieces: Piece[], whole?: KeepWhy): Promise<KeptChange> {
  const why = whole ?? pieces.map(whyOf).find((x) => x)
  const n = { add: 0, del: 0 }
  if (!why)
    for (const p of pieces) {
      const c = countLines(await snapBytes(owner, p.from), await snapBytes(owner, p.to))
      n.add += c.add
      n.del += c.del
    }
  return { path: rel, ...n, pieces: why ? [] : pieces, ...(why ? { whole: why } : {}) }
}

export interface SinceOpts {
  /** 标记之后已经被父对话验收过一次（共用目录的子对话）：只看这之后又动过的 */
  accepted?: string
}

const LOST = {
  mark: '那次评审没有记下当时的内容（旧版面板派的，或者当时没记成）',
  fork: '这个对话是从别的对话分叉出来的，那次评审在原来的对话里',
  gone: '那次评审时留的底已经清掉了（对话归档过，或者太久没动）',
  moved: '那次评审之后项目换了目录或版本管理',
  restart: '那次评审之后面板重启过、或者 P4 中途连不上，漏记了一段命令改的',
}

/** 标记之后这个对话又改了什么。一时读不出来（P4 忽然连不上）抛错，不能当成没改 */
export async function keptSince(task: SinceTask, dir: string, mark: string, o: SinceOpts = {}): Promise<KeptSince> {
  const m = parseMark(mark)
  if (!m) return { lost: LOST.mark }
  if (m.taskId !== task.id) return { lost: LOST.fork }
  await settleKeptTurn(task.id)
  const was = await readMark(task.id, m.at)
  if (!was) return { lost: LOST.gone }
  const { vcs } = await detectVcs(dir).catch(() => ({ vcs: 'none' }))
  if (was.dir !== path.resolve(dir) || was.vcs !== vcs) return { lost: LOST.moved }
  const later = o.accepted && o.accepted > m.at ? o.accepted : ''
  return changesFrom(task, dir, vcs, { at: later || m.at, then: was.files, accepted: !!later })
}

/** 这个对话第一次改之前到现在的全部改动：没有库里的版本可比的项目（SVN、没有版本管理）第一次评审看这个 */
export async function keptWhole(task: SinceTask, dir: string, vcs: string): Promise<KeptChange[]> {
  await settleKeptTurn(task.id)
  const r = await changesFrom(task, dir, vcs, { at: '', then: {}, accepted: false })
  return 'files' in r ? r.files : []
}

/**
 * 记过的每个文件是不是已经撤回去了：现在和这个对话第一次改它之前一样，或者这个对话改的那几处都不在了——用面板撤掉的有记录，
 * 自己改回去的按留底的内容认（piecesOf），之后别的对话又改过同一个文件也不影响。
 * 不拿 keptWhole 里有没有来反推：脚本新建没 add 的源码、生成的表格在那里多半当产物不算，可它们还在，不能说成撤回去了。
 * 改之前没留内容的说不清，P4 里问库里那一版，别的算还在；一时读不了的也算还在。清掉了留底的、分叉出来的不在里面
 */
async function keptUndone(task: SinceTask, dir: string): Promise<Map<string, boolean>> {
  const taskId = task.id
  await settleKeptTurn(taskId)
  const out = new Map<string, boolean>()
  const taken = takenOver(taskId, dir)
  /** 还在、可改之前没留内容的（脚本改的） */
  const blank: string[] = []
  let ran: ReturnType<typeof commandsNow> | undefined
  /** 撤完以后这一轮又用命令改了它：还没记进留底，单独问一次；问不到 P4 时说不清 */
  const again = async (rel: string) => {
    const cmd = await (ran ??= commandsNow(taskId))
    return cmd.cut || cmd.files.some((f) => f.rel === rel)
  }
  for (const [rel, steps] of (await stepsSince(taskId, dir, '', true))?.steps ?? []) {
    const abs = path.join(dir, rel)
    const now = await takeSnap(taskId, abs).then(
      (s) => s ?? { gone: true as const },
      () => undefined,
    )
    const live = steps.filter((s) => !s.undone)
    const end = now && { abs, now, other: touchedByOther(abs, taskId), taken }
    const undone =
      (!!now && sameSnap(steps[0].from, now)) ||
      (live.length
        ? !!end && live.every(hasBoth) && !(await piecesOf(undefined, steps, end)).length
        : !(await again(rel)))
    out.set(rel, undone)
    if (!undone && !live.every(hasBoth)) blank.push(rel)
  }
  for (const rel of await reverted(task, dir, blank)) out.set(rel, true)
  return out
}

/** 没有留底的几个文件里，P4 上已经还原掉的（p4 revert）：和库里一样，那一版又比这个对话早。对话开始以后提交的不算 */
async function reverted(task: SinceTask, dir: string, files: string[]) {
  const start = Date.parse(task.messages[0]?.at ?? '') || 0
  if (!files.length || !start || (await detectVcs(dir).catch(() => ({ vcs: 'none' }))).vcs !== 'p4') return []
  const st = await p4Pending(dir, files, start)
  return files.filter((f) => st?.get(f) === 'back')
}

/**
 * 这个对话改过、现在还在的文件：「审查改动」有没有可审的、第一次评审列哪些都看这一份，两边各算各的话会派出一次没东西可看的评审。
 * 清单和消息里有工具调用的、留底里记过的都算上（撤销那一轮时没有留底、没动的不在清单里），减去撤回去了的；
 * 留底里没有的（分叉出来的对话、清掉了）看消息里记的。more 是另外要算上的，例如这一轮命令刚改的
 */
export async function keptLeft(task: SinceTask, dir: string, more: Iterable<string> = []) {
  const undone = await keptUndone(task, dir)
  const own = new Set([...ownFiles(task, dir), ...more, ...undone.keys()])
  for (const f of undoneFiles(task, dir)) if (!undone.has(f)) undone.set(f, true)
  return { left: [...own].filter((f) => !undone.get(f)), undone: [...undone.keys()].filter((f) => undone.get(f)) }
}

/**
 * 这个对话自己动手改的（编辑工具、命令里看得出动哪个文件的 `sed -i`、rm、mv），since 之后的。命令顺带改了、没有留底的
 * 分不清是不是产物，不算，所以也不用去问命令改了什么：P4 忽然连不上、面板中途重启都答得出来。没在留底返回 undefined。
 * 「更改」清单靠 CLI 报的写文件记，没有命令改的；这一轮还没结束时消息里也还没有它们，收尾时都看这里
 */
export async function keptEdits(task: SinceTask, dir: string, since = ''): Promise<KeptChange[] | undefined> {
  await settleKeptTurn(task.id)
  const { vcs } = await detectVcs(dir).catch(() => ({ vcs: 'none' }))
  const r = await changesFrom(task, dir, vcs, { at: since, then: {}, accepted: false, own: true })
  return 'files' in r ? r.files.filter((f) => !f.loose) : undefined
}

async function changesFrom(
  task: SinceTask,
  dir: string,
  vcs: string,
  /** own：只看它自己动手改的，不查命令顺带改了什么 */
  o: { at: string; then: Record<string, Snap>; accepted: boolean; own?: true },
): Promise<KeptSince> {
  const kept = await stepsSince(task.id, dir, o.at)
  if (!kept) return { lost: LOST.gone }
  if (!o.own && o.at && kept.unsure && kept.unsure > o.at) return { lost: LOST.restart }
  const cmd = o.own ? NO_COMMANDS : await commandsNow(task.id)
  if (cmd.cut) throw new Error('问不到 P4 现在签出着哪些文件')
  const since = Date.parse(o.at) || 0
  // 读不了（被别的程序占着）就抛错，不能当成没改；原来的文件换成了目录算没有了
  const now = async (rel: string): Promise<Snap> =>
    (await takeSnap(task.id, path.join(dir, rel))) ?? { gone: true as const }
  const others = (rel: string) => touchedByOther(path.join(dir, rel), task.id, since)
  const taken = takenOver(task.id, dir)
  const end = (rel: string, to: Snap, other: boolean): End => ({ abs: path.join(dir, rel), now: to, other, taken })

  const hand = handmade(task, dir)
  /** 编辑工具改过的：一定算。值是接起来的几段 */
  const tool = new Map<string, Piece[]>()
  /** 命令、用户动过的（`rm`、`cp`、sed 有留底的也在这里）：P4 里要再问一次算不算数，删掉一份没进库的日志不算 */
  const loose = new Map<string, Piece[]>()
  const byCommand = new Map<string, CommandFile>(cmd.files.map((f) => [f.rel, f]))
  for (const [rel, steps] of kept.steps) {
    const mine = steps.filter((s) => !isCommand(s))
    if (mine.length < steps.length && !byCommand.has(rel)) byCommand.set(rel, { rel })
    // 验收过的：之前的样子已经收下了，从那之后第一次动它算起
    const from = o.accepted ? undefined : o.then[rel]
    // 都用面板撤掉了的不算；撤完又用命令改过的，下面按命令改的算
    if (!from && mine.every((s) => s.undone)) continue
    const pieces = await piecesOf(from, mine, end(rel, await now(rel), others(rel)))
    ;(hand.has(rel) && !mine.every((s) => s.cmd) ? tool : loose).set(rel, pieces)
  }
  for (const [rel, from] of Object.entries(o.then)) {
    if (tool.has(rel) || loose.has(rel) || (o.accepted && !byCommand.has(rel)) || others(rel)) continue
    loose.set(rel, await piecesOf(from, [], end(rel, await now(rel), false)))
  }
  /** 命令改的、评审那时还没碰过：新建的知道原来没有，别的不知道改之前什么样 */
  const blank = new Set<string>()
  for (const { rel, born } of byCommand.values()) {
    if (tool.has(rel) || loose.has(rel) || rel in o.then) continue
    const to = await now(rel)
    if (born && 'gone' in to) continue
    loose.set(rel, born ? [{ from: { gone: true }, to }] : [])
    if (!born) blank.add(rel)
  }

  const doubtful = [...loose].filter(([rel, p]) => (p.length || blank.has(rel)) && !product(p)).map(([rel]) => rel)
  const counts = await countable(dir, vcs, doubtful, hand, since)
  const files: KeptChange[] = []
  for (const [rel, pieces] of tool) if (pieces.length) files.push(await changeOf(task.id, rel, pieces))
  for (const rel of doubtful) {
    if (!counts(rel)) continue
    const f = await changeOf(task.id, rel, loose.get(rel)!, blank.has(rel) ? 'command' : undefined)
    const seen = kept.steps.get(rel)?.some((s) => !s.cmd && !s.undone && !isCommand(s))
    files.push({ ...f, ...(!seen && { loose: true }) })
  }
  return { files, ...(cmd.unsure ? { blind: true } : {}) }
}

/** 几个文件的增量，拼成统一差异；看不到增量的不在里面 */
export async function keptDiffOf(taskId: string, files: KeptChange[], context: number): Promise<string> {
  const parts: string[] = []
  for (const f of files)
    for (const p of f.pieces)
      parts.push(unifiedDiff(f.path, await snapBytes(taskId, p.from), await snapBytes(taskId, p.to), context))
  return parts.filter(Boolean).join('\n')
}
