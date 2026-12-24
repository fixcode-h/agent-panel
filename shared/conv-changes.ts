import type { CutTurn, FileChange, Task, TaskMessage, TurnChanges } from './schema.ts'
import { leftFiles } from './turn/left-files.ts'
import { turnRecords } from './turn/turn-records.ts'
import { isKept, type Unkept } from './turn/unkept.ts'
import { currentRound } from './turn-outputs/pick.ts'

/**
 * 整个对话改了哪些文件：把每一轮记在总结消息上的改动（turnChanges，见 server/turn/changes.ts）按先后合起来。
 * 对话停下来以后，最后面那张「这个对话改了 N 个文件」卡片读它（以前每一轮总结下面各挂一张，用户要只看整个对话的）。
 *
 * 撤销过的那几轮、在右栏里单独撤掉的文件不算；同一个文件在几轮里都改过时增删行数相加。spans 按先后拼起来，
 * 看差异、撤销都按这串 spans 走（server/turn/spans.ts 的 spansFileDiff / undoSpans 本来就支持多段）
 */
export interface ConvChanges {
  spans: TurnChanges['spans']
  files: FileChange[]
  /** 带着改动的那几轮的总结消息 id：撤销时一起标上撤销过 */
  turns: string[]
  /** 改过、但都已经撤销的轮数：卡片上写「已撤销」 */
  reverted: number
  /**
   * 没算进来的文件：同目录别的对话那段时间改的（server/turn/owners.ts 剔除的），卡片上说明一句。
   * 别的轮里这个对话自己也改过的不列：它已经在 files 里了
   */
  others: string[]
  /**
   * files 里没有留底、撤销时不会动的（命令行改的、二进制……，不是 git 的项目才有，ADR 0112）。
   * 撤销过的那几轮里的也在：它们还是改过的样子，不能因为那一轮标了「已撤销」就从卡片上消失；
   * 之后又改过它、有留底的不列——撤销时会动，写成「没有留底」就说反了
   */
  unkept: Unkept[]
  /** 有一轮问不到 P4：命令行改的文件可能没列全 */
  unsure: boolean
}

export function convChanges(messages: Pick<TaskMessage, 'id' | 'turnChanges'>[]): ConvChanges {
  const spans: TurnChanges['spans'] = []
  const files = new Map<string, FileChange>()
  const turns: string[] = []
  const others = new Set<string>()
  const unkept = new Map<string, Unkept>()
  const stayed = new Map<string, Unkept>()
  let reverted = 0
  let unsure = false
  for (const m of messages) {
    const ch = m.turnChanges
    if (!ch?.files.length) continue
    for (const u of ch.unkept ?? []) (ch.revertedAt ? stayed : unkept).set(u.path, u)
    const left = leftFiles(ch)
    // 一个一个撤完的和撤了整轮的一样
    if (ch.revertedAt || !left.length) {
      reverted++
      continue
    }
    unsure ||= !!ch.unsure
    turns.push(m.id)
    spans.push(...ch.spans)
    for (const p of ch.others ?? []) others.add(p)
    for (const f of left) {
      const had = files.get(f.path)
      if (had) files.set(f.path, { ...had, add: had.add + f.add, del: had.del + f.del })
      else files.set(f.path, { ...f })
    }
  }
  for (const [path, u] of stayed)
    if (!files.has(path)) {
      files.set(path, { path, add: 0, del: 0 })
      unkept.set(path, u)
    }
  return {
    spans,
    files: [...files.values()],
    turns,
    reverted,
    others: [...others].filter((p) => !files.has(p)),
    unkept: [...unkept.values()],
    unsure,
  }
}

/**
 * 看、撤一个文件要用的那几段：记着改过它的那几轮。单独撤掉过它的那几轮不算，之后又改了它的话只剩后来改的；
 * 只有别的对话改了它的那几轮也不算（git 的快照拍整个目录，里面带着别人改的）
 */
export const fileSpans = (messages: Pick<TaskMessage, 'turnChanges'>[], file: string) =>
  messages.flatMap(({ turnChanges: ch }) => {
    const mine = ch && !ch.revertedAt && !ch.undone?.includes(file) && ch.files.some((f) => f.path === file)
    return mine ? ch.spans : []
  })

export type RecordedMessage = Pick<TaskMessage, 'id' | 'role' | 'at' | 'delivery' | 'turnChanges' | 'tools'>
/** 执行中发的消息里没有另起一轮的：插进当前这一轮的、还排着没处理的 */
const SAME_TURN: readonly string[] = ['steer', 'notes', 'held', 'pending']

/**
 * 把消息按轮分开：一轮的改动记录挂在它最后的总结上（record），到下一轮开始还没等到的就是没有记录
 *（以前的对话、正在跑的这一轮）。看「这一轮改了什么」先看有没有记录，没有才看工具调用
 */
export function splitTurns<M extends RecordedMessage>(messages: M[]): { messages: M[]; record?: M }[] {
  const out: { messages: M[]; record?: M }[] = []
  let turn: M[] = []
  /** 排着队的那条消息什么时候开始处理：它在消息里夹在上一轮中间，到那时才是新的一轮 */
  let next = ''
  const end = (record?: M) => {
    if (turn.length) out.push({ messages: turn, record })
    turn = []
  }
  for (const m of messages) {
    if (next && m.at >= next) {
      end()
      next = ''
    }
    if (m.role === 'user' && !SAME_TURN.includes(m.delivery?.how ?? '')) {
      if (m.delivery && m.delivery.at > m.at) next = m.delivery.at
      else end()
    }
    turn.push(m)
    if (m.turnChanges) end(m)
  }
  end()
  return out
}

/**
 * 消息里记着的文件现在怎样（改动卡片上还列着的见 convChanges）：
 * open 是工具报过、那一轮还没有记录的（以前的对话、正在跑的这一轮），说不清；
 * gone 是有记录、已经不剩改动的：撤掉了，或者那一轮里改了又改回去。
 * cut 是撤回时截掉、还记着改动的那几轮（TaskChild.cutTurns）
 */
export function recorded(messages: RecordedMessage[], cut: CutTurn[] = []) {
  const seen = new Set(cut.flatMap((c) => c.turnChanges.files.map((f) => f.path)))
  const open = new Set<string>()
  for (const { messages: turn, record } of splitTurns(messages)) {
    const edits = turn.flatMap((m) => m.tools.filter((x) => x.kind === 'edit'))
    const ch = record?.turnChanges
    // 没改成的（原文对不上、被拒绝）不算动过它
    if (!ch) for (const x of edits) if (!x.failed) open.add(x.label)
    for (const f of ch?.files ?? []) seen.add(f.path)
    if (ch?.spans.some(isKept)) for (const x of edits) seen.add(x.label)
  }
  const left = new Set(convChanges([...cut, ...messages]).files.map((f) => f.path))
  return { open, gone: new Set([...seen].filter((p) => !left.has(p) && !open.has(p))) }
}

/**
 * 右栏「本对话改动」列哪些文件：和改动卡片（整个对话）同一份，再加上还没有记录的那几轮改的。能不能审、能不能单独撤也看这份。
 * git 项目的「更改」清单（Task.changes）是按差异算的，本来就全，照用。不是 git 的项目里它只记 CLI 报的写文件，要按每轮的记录对一遍：
 * - 用命令改的（sed、脚本）它没有，补上：以前卡片上有、右栏没有，没法在那里单独撤，也没有「审查改动」；
 * - 撤掉了的、改了又改回去的去掉；
 * - 增删行数是把编辑工具的参数加起来的：改一行、参数里带着前后几行，就算成好几行，换成记下的实际行数。
 *   没有留底、还没有记录的照旧
 */
export function changeList(task: {
  changes: FileChange[]
  messages: RecordedMessage[]
  child?: Task['child']
}): FileChange[] {
  const turns = turnRecords(task)
  // 中途从 P4 换成 git 的看最近一轮用的是哪种
  const last = turns.filter((m) => m.turnChanges?.spans.length).at(-1)
  if (!last?.turnChanges?.spans.some(isKept)) return task.changes
  const ch = convChanges(turns)
  const { open, gone } = recorded(task.messages, task.child?.cutTurns)
  const rest = new Map(ch.files.map((f) => [f.path, f]))
  const rough = new Set([...open, ...ch.unkept.map((u) => u.path)])
  const listed = task.changes
    .filter((c) => !gone.has(c.path))
    .map((c) => {
      const f = rest.get(c.path)
      rest.delete(c.path)
      return f && !rough.has(c.path) ? { ...c, add: f.add, del: f.del } : c
    })
  return [...listed, ...rest.values()]
}

/**
 * 改动卡片看哪一段（设计稿 designs/Bug模式子对话体验-设计稿.md 第 3 节）：
 * round 是这一轮（用户最后一次发话以后到它停下，和本轮产出同一个口径 currentRound），conv 是整个对话
 */
export type ChangeScope = 'round' | 'conv'
export const parseScope = (v: unknown): ChangeScope => (v === 'round' ? 'round' : 'conv')

/** 按范围算改动：差异、撤销、卡片都调这一处，三边算的是同一批轮次 */
export function scopeChanges(messages: Pick<TaskMessage, 'id' | 'role' | 'turnChanges'>[], scope: ChangeScope) {
  return convChanges(scope === 'round' ? currentRound(messages) : messages)
}

/**
 * 某一轮（turn 是它的总结消息）之前，这个对话改过某个文件的段，撤销过的几轮也算。撤一轮时要看：
 * 单独撤一个文件会一直撤回对话开始时，之后再撤这一轮，它已经比这一轮开始时还早，不能当成「后来又被改过」。
 * base 是对话开始时的提交（Task.baseRef）：开始以后用户、别的对话先改过它，那个样子和哪一轮改之前都对不上，要另外算上
 */
export function earlierSpans(messages: Pick<TaskMessage, 'id' | 'turnChanges'>[], turn: string, base = '') {
  const at = messages.findIndex((m) => m.id === turn)
  const before = messages.slice(0, Math.max(at, 0)).flatMap((m) => m.turnChanges ?? [])
  const start = base ? [{ from: base, to: base }] : []
  return (file: string) => [...start, ...before.flatMap((c) => (c.files.some((f) => f.path === file) ? c.spans : []))]
}

/**
 * 卡片先看哪一段（want 是设置里选的）：这一轮只聊了几句、没改文件时先看整个对话。
 * 这一轮改过、已经撤掉的留在这一轮写「已撤销」：跳去整个对话的话，刚点完撤销卡片又写「这个对话改了 1 个文件」、
 * 按钮还是「撤销」，看着像没撤成，再点一次会把更早几轮的也撤掉
 */
export function firstScope(round: ConvChanges, conv: ConvChanges, want: ChangeScope): ChangeScope {
  return want === 'round' && !round.files.length && !round.reverted && conv.files.length ? 'conv' : want
}
