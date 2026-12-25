/**
 * 把一个对话（和它的子对话）整理成给模型看的材料：用户的每句原话带编号，两句之间写 Agent 做了什么、面板推来过什么。
 * 都是消息记录里的事实。没有「Agent 改了哪些文件」，模型分不清用户说的「这里」是哪里；
 * 没有「面板推来过什么」，会把面板自己的毛病算到 Agent 头上
 */
import { ymd } from '../../datetime.ts'
import { relPath } from '../../experience-gate.ts'
import type { Task, TaskMessage } from '../../schema.ts'
import { clip } from '../../text.ts'
import { saidIn, sameWords } from './said.ts'

/** 对话树里的一个：顶层对话和它名下的子对话，roots 是它干活的目录（换相对路径用） */
export interface HistoryTask {
  id: string
  title: string
  messages: TaskMessage[]
  roots: string[]
  /** AI 分析开出来的对话：第一句是面板写的 */
  analysis?: Task['analysis']
}

/** 用户的一句话。key 是给模型看的编号，模型只回编号，原话由面板按编号取 */
export interface HistoryWord {
  key: string
  task: string
  msg: string
  at: string
  text: string
  /** 是在回答 Agent 的哪个问题 */
  ask?: string
  /** 这句话说的多半是这几个文件：说完以后 Agent 改的；说完没再改的，是说之前刚改的 */
  near: string[]
}

export interface HistoryMaterial {
  /** 一段一段给模型看：说得多的对话分几段，每段一次调用 */
  parts: { text: string; words: HistoryWord[] }[]
  /** Agent 读过、改过的文件（相对项目根）和跑过的命令：模型写的文件、命令都要在这里面 */
  files: Set<string>
  commands: string[]
}

/** 一段最多放多少字的原话、多少句；再加上 Agent 做了什么，一段在一万字上下 */
const PART_WORDS = 7_000
const PART_COUNT = 40
/** 一句最多给模型看多少字：贴了整段日志的，头尾各留一截就看得出在说什么 */
export const WORD_MAX = 600
/** 两句之间 Agent 做的事：一段里平均分这么多字，每一处最少、最多多少 */
export const STEPS_MAX = 5_000
const STEP_MIN = 80
const STEP_MAX = 420
/** 后面几段和「接着看」的开头带上前面几句，免得「还是不对」不知道在说什么 */
const CONTEXT = 2

interface Step {
  edits: string[]
  runs: { cmd: string; failed: boolean }[]
  /** 面板推来的是哪几种，和推了什么（开头一截） */
  panel: { kind: string; text: string }[]
  /** 回复的结尾：用户多半是看着它说的话 */
  tail: string
}
type Entry = { at: string } & ({ word: HistoryWord } | { step: Step })

/** 面板推给 CLI 的几种消息（shared/panel-kind.ts）。note 是用户改设置的说明，算不上推的 */
const PANEL: Partial<Record<NonNullable<TaskMessage['panel']>, string>> = {
  background: '后台命令的结果',
  build: '编译的结果',
  nudge: '催促接着做',
  helpers: '子任务的结果',
  child: '子对话的回报',
  ask: '子对话的提问',
  wrapup: '收尾检查',
  hook: '结束前的检查',
  workflow: '工作流的消息',
  action: '等用户操作的结果',
  watch: '等别的对话的结果',
}

const line = (s: string, n: number) => clip(s, n, { oneLine: true })
const uniq = <T>(xs: T[]) => [...new Set(xs)]
const outside = (f: string) => /^(?:[a-z]:)?\//i.test(f) || f.startsWith('../')

/** 从消息里收集；同一句话在父子对话里各有一份（转述时附的原话），只算一次 */
function collect(tasks: HistoryTask[]) {
  const entries: Entry[] = []
  const seen = new Set<string>()
  const files = new Set<string>()
  const commands = new Set<string>()
  for (const tk of tasks) {
    for (const { id, ...w } of saidIn(tk)) {
      if (seen.has(id) || seen.has(sameWords(w))) continue
      seen.add(id).add(sameWords(w))
      entries.push({ at: w.at, word: { ...w, task: tk.id, key: '', near: [] } })
    }
    for (const m of tk.messages) {
      const step: Step = { edits: [], runs: [], panel: [], tail: '' }
      const kind = m.panel && PANEL[m.panel]
      if (kind) step.panel.push({ kind, text: line(m.text, 120) })
      if (m.role === 'agent') step.tail = m.text
      for (const x of m.tools) {
        const label = x.label.trim()
        if (!label) continue
        if (x.kind === 'edit' || x.kind === 'read') {
          const f = relPath(label, tk.roots)
          if (!f || outside(f)) continue
          files.add(f)
          if (x.kind === 'edit') step.edits.push(f)
        } else if (x.kind === 'run') {
          commands.add(label)
          step.runs.push({ cmd: label, failed: !!x.failed || !!x.exitCode })
        }
      }
      if (step.edits.length || step.runs.length || step.panel.length || step.tail.trim())
        entries.push({ at: m.at, step })
    }
  }
  // 子对话和父对话的消息按时间交错；同一时刻的先写用户说的，再写 Agent 做的
  entries.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : Number('step' in a) - Number('step' in b)))
  return { entries, files, commands: [...commands] }
}

/** 相邻的几步合成一处：两句话之间 Agent 常常有几十条消息 */
function mergeSteps(entries: Entry[]): Entry[] {
  const out: Entry[] = []
  for (const e of entries) {
    const last = out.at(-1)
    if ('step' in e && last && 'step' in last) {
      last.step.edits.push(...e.step.edits)
      last.step.runs.push(...e.step.runs)
      last.step.panel.push(...e.step.panel)
      if (e.step.tail.trim()) last.step.tail = e.step.tail
    } else out.push('step' in e ? { at: e.at, step: structuredClone(e.step) } : e)
  }
  return out
}

/** 太长的路径省掉中间几层：文件名要留全，模型照着抄回来面板才认得出（./find.ts 的 knownPaths） */
function shortPath(p: string, max: number): string {
  if (p.length <= max) return p
  const parts = p.split('/')
  const name = parts.pop()!
  let head = ''
  for (const x of parts) {
    if (head.length + x.length + name.length + 3 > max) break
    head += `${x}/`
  }
  return `${head}…/${name}`
}

/**
 * 两句话之间发生了什么。按项取舍、不从中间切断：改了哪些文件最要紧，放在最前；
 * 面板推来过什么一定写种类（不写就分不清是谁干的），内容用剩下的字数
 */
function stepText(s: Step, max: number): string {
  const kinds = uniq(s.panel.map((p) => p.kind)).slice(-3)
  const pushed = kinds.length ? `面板推来 ${kinds.join('、')}` : ''
  let room = max - (pushed ? pushed.length + 1 : 0)
  const bits: string[] = []
  const add = (bit: string) => {
    bits.push(bit)
    room -= bit.length + 1
  }
  /** 最近的在前面挑，放得下几个写几个，至少一个 */
  const addList = (head: string, xs: string[], most: number, one: (x: string) => string) => {
    if (!xs.length || (bits.length && room < head.length + 20)) return
    const shown: string[] = []
    let used = head.length + 8
    for (const x of xs.slice(-most).reverse()) {
      const text = one(x)
      if (shown.length && used + text.length + 1 > room) break
      shown.unshift(text)
      used += text.length + 1
    }
    add(`${head} ${shown.join('、')}${xs.length > shown.length ? ` 等 ${xs.length} 个` : ''}`)
  }
  const failed = uniq(s.runs.filter((r) => r.failed).map((r) => r.cmd))
  const ran = uniq(s.runs.filter((r) => !r.failed).map((r) => r.cmd)).filter((c) => !failed.includes(c))
  addList('Agent 改了', uniq(s.edits), 6, (p) => shortPath(p, 110))
  addList('命令失败', failed, 2, (c) => line(c, 90))
  addList('跑了', ran, 3, (c) => line(c, 70))
  // 推来的内容和回复结尾分剩下的：用户说的话多半是冲着结论去的，开头那些过程不用给
  const tail = s.tail.replace(/\s+/g, ' ').trim()
  const last = s.panel.at(-1)
  const forPanel = last ? Math.min(last.text.length, tail ? Math.floor(room / 2) : room) : 0
  const what =
    last?.text && forPanel >= Math.min(20, last.text.length) ? `${pushed}：${line(last.text, forPanel)}` : pushed
  if (what) room -= what.length - pushed.length
  if (tail && room > 38) bits.push(`回复结尾「${tail.length > room - 8 ? `…${tail.slice(-(room - 8))}` : tail}」`)
  return [what, ...bits].filter(Boolean).join('；')
}

/** 太长的一句头尾各留一截：头上说要什么，末尾常常才是重点，中间多半是贴的日志 */
const wordText = (text: string) =>
  clip(text, WORD_MAX, { tailRatio: 2 / 3, mark: (n) => `\n……（中间省了 ${n} 字）……\n` })

const when = (at: string) => ymd(new Date(at))

/** 每句话说的是哪些文件：说完到下一句之间改的；没改过的取说之前刚改的 */
function fillNear(entries: Entry[]) {
  entries.forEach((e, i) => {
    if (!('word' in e)) return
    const edits = (from: number, step: number) => {
      for (let k = from; k >= 0 && k < entries.length; k += step) {
        const x = entries[k]
        if ('word' in x) {
          // 连着说两句的，中间没有动静，再往外找
          if (Math.abs(k - i) === 1) continue
          return []
        }
        if (x.step.edits.length) return uniq(x.step.edits)
      }
      return []
    }
    const after = edits(i + 1, 1)
    e.word.near = after.length ? after : edits(i - 1, -1)
  })
}

/**
 * 分叉抄来的一段到什么时候为止。copied 是按任务文件里的用户消息算的，提问卡上的回答不在里面；
 * 抄的总是连续的开头，所以抄来的最后一句到下一句之间的回答也是抄来的
 */
function copiedUntil(root: HistoryTask, copied: ReadonlySet<string>): string {
  const own = saidIn(root).filter((w) => w.id === w.msg)
  const last = own.map((w) => copied.has(sameWords(w))).lastIndexOf(true)
  // 抄来的后面没有自己的话：整段都是抄的
  return last < 0 ? '' : (own[last + 1]?.at ?? '9999')
}

/**
 * since：看过的对话又有了新话，只看这之后说的；copied：分叉时从别的对话抄来的那几句（在那边看）。
 * 不看的只留几句当上下文，不带编号
 */
export function historyMaterial(tasks: HistoryTask[], since = '', copied?: ReadonlySet<string>): HistoryMaterial {
  const { entries: raw, files, commands } = collect(tasks)
  const entries = mergeSteps(raw)
  fillNear(entries)
  const words = entries.flatMap((e) => ('word' in e ? [e.word] : []))
  const cut = copied?.size && tasks.length ? copiedUntil(tasks[0], copied) : ''
  const isCopied = (w: HistoryWord) => !!copied?.has(sameWords(w)) || (w.task === tasks[0].id && w.at < cut)
  const fresh = words.filter((w) => w.at > since && !isCopied(w))
  fresh.forEach((w, i) => (w.key = `w${i + 1}`))
  const material: HistoryMaterial = { parts: [], files, commands }
  let from = 0
  for (const n of partSizes(fresh.map((w) => w.text.length))) {
    const mine = fresh.slice(from, (from += n))
    material.parts.push({ text: partText(entries, words, mine), words: mine })
  }
  return material
}

/** 这么多句话分几段、每段几句：lens 是每句多少字。估价（./pick.ts）用同一套切法 */
export function partSizes(lens: number[]): number[] {
  const out: number[] = []
  let used = 0
  for (const len of lens) {
    const n = Math.min(len, WORD_MAX)
    if (!out.length || out.at(-1)! >= PART_COUNT || used + n > PART_WORDS) {
      out.push(0)
      used = 0
    }
    out[out.length - 1]++
    used += n
  }
  return out
}

function partText(entries: Entry[], words: HistoryWord[], mine: HistoryWord[]): string {
  const first = words.indexOf(mine[0])
  const start = entries.findIndex((e) => 'word' in e && e.word === words[Math.max(0, first - CONTEXT)])
  const lastAt = entries.findIndex((e) => 'word' in e && e.word === mine.at(-1))
  const nextWord = entries.findIndex((e, i) => i > lastAt && 'word' in e)
  // 说之前 Agent 刚做的那一处也带上：第一句话多半就是冲着它说的；最后一句后面的也带上，看得出 Agent 怎么改的
  const before = start > 0 && 'step' in entries[start - 1] ? start - 1 : start
  const span = entries.slice(before, nextWord < 0 ? undefined : nextWord)
  const steps = span.filter((e) => 'step' in e).length
  const each = Math.max(STEP_MIN, Math.min(STEP_MAX, Math.floor(STEPS_MAX / Math.max(1, steps))))
  return span
    .map((e) => {
      if ('step' in e) return `  （${stepText(e.step, each)}）`
      const w = e.word
      const ask = w.ask ? `（回答 Agent 的提问「${line(w.ask, 120)}」）` : ''
      return `${mine.includes(w) ? `[${w.key}]` : '[前面说过的]'} ${when(w.at)} 用户说${ask}：${wordText(w.text)}`
    })
    .join('\n')
}
