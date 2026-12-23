/**
 * 诊断报告里的原文（设计稿 2026-11-10「诊断报告：取消时清理临时日志，定位用日志原文和代码原文」第 3 节）：
 * Agent 只写「在哪」，原文由面板取；Agent 摘抄的原文，面板按来源逐字核对，对不上就拒收这一版。
 * - 代码（codeRefs）：交报告时读出那几行存进快照，之后回看都是当时的代码；marks.text 要在那一行里逐字出现，
 *   加了临时日志行号偏了几行的，在附近 ±5 行里找到就改过去并告诉 Agent（实跑 F5：高亮到了错的一行）；
 * - 用户贴的日志（quotes kind: log）：按「第几份报告上贴的、第几行」取原文；Agent 抄了原文的要对得上（实跑 F7）；
 *   Agent 自己找到、读过的日志文件写 file，按文件的行号取（用户 2026-11-13 报：没地方写，只好塞进描述里，报告上一团乱）；
 * - 命令输出（kind: run）：在这个对话的工具输出里逐字（空白归一）找；
 * - 构造数据的复现只算推演，不能当排除假设的依据（实跑 F8）。
 * 这里只放纯函数；读文件、取版本管理的 diff 由宿主给（BugSource，server/exec 里接上）
 */
import type { BugCase, BugCollect, BugEnv, BugLogPoint, BugQuote, CodeRef, Diagnosis } from './diagnosis-schema.ts'
import { lineDiff, TEMP_LOG } from './cleanup.ts'
import { phaseOf } from './phase.ts'
import { fileLead, pastedLog } from './log-watch.ts'
import { LOG_NEAR, shiftQuote } from './quote-shift.ts'
import { resolveSelfChecks } from './self-check.ts'
import type { TaskMessage } from '../schema.ts'

/** 宿主给的读取能力：交报告时同步调用（工具调用本来就在等结果，读几个小文件不碍事） */
export interface BugSource {
  /** 读项目里的文件（相对对话目录，也认绝对路径）；读不到返回 undefined */
  read(file: string): string | undefined
  /**
   * 读文件的第 start~end 行（行号从 1 起）和总行数：日志文件常常几十上百 MB，read 只认 5 MB 以内的；
   * 宿主没给或读不到返回 undefined
   */
  lines?(file: string, start: number, end: number): { text: string; total: number } | undefined
  /** 版本管理里某次改动对这个文件的 diff（git show）；取不到返回 undefined */
  show?(rev: string, file: string): string | undefined
  /** 版本管理里某次改动的作者、日期、标题（git show -s）；取不到返回 undefined */
  commit?(rev: string): { author: string; date: string; title: string } | undefined
  /** 这个文件现在和对话开始时比的 diff（unified diff，新文件和空文件比）；取不到返回 undefined */
  diff?(file: string): string | undefined
  /**
   * 现在和对话开始时比改了哪些文件（含没跟踪的新文件），按对话目录现查；取不到返回 undefined。
   * 面板记的改动（Task.changes）只认改文件工具和每轮结束时的快照，这一轮里用命令写的文件、中途换了目录写的文件都不在里面
   */
  changed?(): string[] | undefined
  /** 环境（操作系统、分支、最近提交…，shared/bug/env.ts）：交第一份报告时取一次；取不到返回 undefined */
  env?(): BugEnv | undefined
}

/** 一段代码最多引用这么多行：出错的那几行，调用方另起一段 */
export const MAX_REF_LINES = 30
/** 一条日志引用最多这么多行 */
const MAX_QUOTE_LINES = 30
/** 标记的那一行找不到原文时，往上下各找这么多行（临时日志把行号挤偏了） */
const NEAR = 5

const linesOf = (s: string) => s.replace(/\r\n?/g, '\n').replace(/\n$/, '').split('\n')
const norm = (s: string) => s.replace(/\s+/g, ' ').trim()
const short = (s: string, n = 120) => (s.length > n ? `${s.slice(0, n)}…` : s)

/** 已证实的结论里不该出现的猜测词（设计稿 4.3）：只提醒，不拒收 */
const VAGUE = ['可能', '应该是', '估计', '大概', '似乎', '也许', '或许']

export type Resolved = { errors: string[]; notes: string[] }

/** 只有旧写法 codeRef 时换成一段 codeRefs（有宿主能取快照时才换，没快照的照旧走工作区现读） */
function legacyRef(c: BugCase): CodeRef[] {
  const r = c.codeRef
  if (c.codeRefs.length || !r?.file) return c.codeRefs
  return [
    {
      id: 'C1',
      role: 'fault',
      file: r.file,
      start: r.start,
      end: r.end,
      marks: r.mark ? [{ line: r.mark, text: '', note: '', level: 'fault' }] : [],
      snapshot: undefined,
    },
  ]
}

/** 一段代码：核对范围、按 marks.text 校准行号、取快照。出错返回给 Agent 的话 */
function resolveRef(ref: CodeRef, src: BugSource, notes: string[], now: string): string {
  const name = ref.id || ref.file
  if (!ref.file.trim()) return `codeRefs 的 ${name} 没写 file（相对项目根的路径）。`
  const content = src.read(ref.file)
  if (content === undefined) return `codeRefs 的 ${name}：读不到 ${ref.file}，file 写相对项目根的路径。`
  const lines = linesOf(content)
  if (ref.end < ref.start) ref.end = ref.start
  if (ref.end - ref.start + 1 > MAX_REF_LINES)
    return `codeRefs 的 ${name}（${ref.file}:${ref.start}-${ref.end}）超过 ${MAX_REF_LINES} 行：只引用出错的那几行（5~15 行），调用方另起一段。`
  if (ref.start > lines.length)
    return `codeRefs 的 ${name}：${ref.file} 只有 ${lines.length} 行，第 ${ref.start} 行不存在。`
  const has = (n: number, text: string) =>
    n >= 1 && n <= lines.length && lines[n - 1].includes(text) && !lines[n - 1].includes(TEMP_LOG)
  const deltas: number[] = []
  for (const m of ref.marks) {
    const text = m.text.trim() ? m.text : ''
    if (!text) continue
    if (has(m.line, text)) {
      deltas.push(0)
      continue
    }
    let found = 0
    for (let k = 1; k <= NEAR && !found; k++)
      found = has(m.line + k, text) ? m.line + k : has(m.line - k, text) ? m.line - k : 0
    if (!found) {
      const at = lines[m.line - 1]
      return `${ref.file}:${m.line} 里没有「${text}」：marks.text 照文件原样写那一行里出错的那几个字${at === undefined ? '' : `（现在第 ${m.line} 行是：${short(at.trim())}）`}。`
    }
    notes.push(
      `${ref.file}:${m.line} 里没有「${short(text, 40)}」，第 ${found} 行有，已按第 ${found} 行标出（加了临时日志后行号会偏，按现在的文件写）。`,
    )
    deltas.push(found - m.line)
    m.line = found
  }
  // 所有带原文的标记都偏了同样几行：整段范围和不带原文的标记一起挪
  const d = deltas[0]
  if (deltas.length && d && deltas.every((x) => x === d)) {
    ref.start += d
    ref.end += d
    for (const m of ref.marks) if (!m.text.trim()) m.line += d
  }
  for (const m of ref.marks) {
    if (m.line < ref.start) ref.start = m.line
    if (m.line > ref.end) ref.end = m.line
  }
  ref.start = Math.max(1, ref.start)
  ref.end = Math.min(lines.length, ref.end)
  ref.snapshot = { text: lines.slice(ref.start - 1, ref.end).join('\n'), at: now }
  return ''
}

/** 用户在哪一份报告上贴的日志：写了 from 按它找，没写取最近贴过日志的那一份 */
function logSource(list: Diagnosis[], from: number | undefined, src?: BugSource) {
  const d = from
    ? list.find((x) => x.version === from)
    : [...list].reverse().find((x) => x.logs.trim() || x.logFiles.length)
  if (!d) return undefined
  // 引用了日志文件、只写了从第几行看的：按行号去文件里找（行号是整个文件的行号）
  const pasted = pastedLog(d.logs)
  if (pasted) return { version: d.version, text: d.logs }
  const lead = d.logs.trim() ? fileLead(d.logs)?.path : undefined
  for (const f of [...new Set([...(lead ? [lead] : []), ...d.logFiles])]) {
    const text = src?.read(f)
    if (text !== undefined) return { version: d.version, text: text.slice(0, 5_000_000) }
  }
  return undefined
}

/** Agent 自己读的日志文件（写了 file）：按文件的行号取原文；没写行号的按抄的第一行在文件里找 */
function resolveFileQuote(q: BugQuote, notes: string[], src?: BugSource): string {
  const file = q.file.trim()
  if (!q.start) {
    const whole = src?.read(file)
    if (whole === undefined)
      return `${q.id}：读不到日志文件 ${file}（或超过 5 MB）。file 写相对项目根或绝对路径，并写 start~end 行号。`
    const first = norm(linesOf(q.text.trim())[0] ?? '')
    const at = first ? linesOf(whole).findIndex((l) => norm(l).includes(first)) : -1
    if (at < 0) return `${q.id} 写的原文在 ${file} 里找不到：写 start~end 行号，或从文件里原样复制，不要删改。`
    q.start = at + 1
    q.end = at + linesOf(q.text.trim()).length
  }
  q.end = Math.max(q.start, q.end ?? q.start)
  if (q.end - q.start + 1 > MAX_QUOTE_LINES) return `${q.id} 超过 ${MAX_QUOTE_LINES} 行：只引用说明问题的那几行。`
  let got = fileLines(file, q.start, q.end, src)
  if (!got) return `${q.id}：读不到日志文件 ${file}。file 写相对项目根或绝对路径。`
  if (q.start > got.total) return `${q.id}：${file} 只有 ${got.total} 行，第 ${q.start} 行不存在。`
  const moved = shiftQuote(q, got.text, (a, b) => fileLines(file, a, b, src)?.text, notes)
  if (moved) got = fileLines(file, q.start, q.end!, src) ?? got
  if (q.text.trim() && !norm(got.text).includes(norm(q.text)))
    return `${q.id} 写的原文和 ${file} 第 ${q.start}~${q.end} 行对不上：从文件里原样复制，不要删改、不要用 … 截断（那几行是：${short(norm(got.text), 200)}）。`
  q.text = got.text
  q.file = file
  q.from = undefined
  return ''
}

/** 文件的第 start~end 行：宿主能按行读就按行读（大日志），否则整个读进来再切 */
function fileLines(file: string, start: number, end: number, src?: BugSource) {
  const got = src?.lines?.(file, start, end)
  if (got) return got
  const whole = src?.read(file)
  if (whole === undefined) return undefined
  const lines = linesOf(whole)
  return { text: lines.slice(start - 1, Math.min(end, lines.length)).join('\n'), total: lines.length }
}

/** 命令输出：这个对话里所有工具输出（空白归一后逐字找） */
const outputsOf = (messages: TaskMessage[]) =>
  messages.flatMap((m) => (m.tools ?? []).map((x) => x.output ?? '').filter(Boolean)).map(norm)

/** 这条引用在之前交过的某一版里原样出现过（那时已核对、取过原文） */
const acceptedBefore = (q: BugQuote, list: Diagnosis[]) =>
  !!q.text.trim() &&
  list.some((d) =>
    d.quotes.some(
      (x) => x.id === q.id && x.kind === q.kind && x.text === q.text && x.file === q.file && x.start === q.start,
    ),
  )

type QuoteCtx = {
  list: Diagnosis[]
  messages: TaskMessage[]
  notes: string[]
  src?: BugSource
  /** quotes 这一轮没写、是档案里沿用的 */
  carried: boolean
  /** 这个对话里的命令输出：引用了 kind: run 才取一次 */
  outputs?: string[]
}

/** 一条原文引用：命令输出、日志文件、用户贴的日志按来源取原文，对不上返回给 Agent 的话 */
function resolveQuote(q: BugQuote, ctx: QuoteCtx): string {
  const { list, notes, src } = ctx
  if (!q.id.trim()) return 'quotes 每一条都要写 id（Q1、Q2…），正文和证据链用编号引用。'
  if (q.kind === 'note') return ''
  if (ctx.carried && acceptedBefore(q, list)) return ''
  if (q.kind === 'run') {
    if (!q.text.trim()) return `${q.id} 是命令输出：text 原样复制实际跑出来的那几行。`
    ctx.outputs ??= outputsOf(ctx.messages)
    const want = norm(q.text)
    if (!ctx.outputs.some((o) => o.includes(want)))
      return `${q.id} 的原文在这个对话的命令输出里找不到：贴实际跑出来的那几行，不要改写；只是转述就改成 kind: note。`
  } else if (q.file.trim()) {
    const bad = resolveFileQuote(q, notes, src)
    if (bad) return bad
  } else {
    const s = logSource(list, q.from, src)
    if (!s)
      return `${q.id}：${q.from ? `第 ${q.from} 份报告上` : '之前'}没有用户贴的日志。引用日志写 from（用户在第几份报告上贴的，报告 #n）和 start~end 行号。`
    const lines = linesOf(s.text)
    if (!q.start) {
      // 只抄了原文：按第一行在日志里找位置
      const first = norm(linesOf(q.text.trim())[0] ?? '')
      const at = first ? lines.findIndex((l) => norm(l).includes(first)) : -1
      if (at < 0)
        return `${q.id} 写的原文在第 ${s.version} 份报告的日志里找不到：写 start~end 行号，或从日志里原样复制，不要删改。`
      q.start = at + 1
      q.end = at + linesOf(q.text.trim()).length
    }
    q.end = Math.max(q.start, q.end ?? q.start)
    if (q.start > lines.length)
      return `${q.id}：第 ${s.version} 份报告的日志只有 ${lines.length} 行，第 ${q.start} 行不存在。`
    if (q.end - q.start + 1 > MAX_QUOTE_LINES) return `${q.id} 超过 ${MAX_QUOTE_LINES} 行：只引用说明问题的那几行。`
    const cut = (a: number, b: number) => lines.slice(a - 1, Math.min(b, lines.length)).join('\n')
    if (shiftQuote(q, cut(q.start, q.end), cut, notes)) q.end = Math.min(q.end!, lines.length)
    const got = cut(q.start, q.end!)
    if (q.text.trim() && !norm(got).includes(norm(q.text)))
      return `${q.id} 写的原文和用户贴的日志第 ${q.start}~${q.end} 行对不上：从日志里原样复制，不要删改、不要用 … 截断（那几行是：${short(norm(got), 200)}）。`
    q.text = got
    q.from = s.version
  }
  const miss = q.highlight.find((h) => h.trim() && !q.text.includes(h))
  if (!miss) return ''
  return q.kind === 'log' && q.start
    ? `${q.id} 的原文里没有「${short(miss, 40)}」（第 ${q.start}~${q.end} 行，附近 ${LOG_NEAR} 行里也找不到对得上的一段）：highlight 写原文里逐字出现的关键值；行号写整个文件的行号（sed -n 'a,bp' | rg -n 打出的是相对行号）。`
    : `${q.id} 的原文里没有「${short(miss, 40)}」：highlight 写原文里逐字出现的关键值。`
}

/** 同一组（codeRefs、quotes）里对不上的最多列几条：每条都带着现在的原文，全列会很长 */
const MAX_LIST = 6
const firstFew = (bad: string[], group: string) =>
  bad.length > MAX_LIST
    ? [
        ...bad.slice(0, MAX_LIST),
        `${group} 里另外还有 ${bad.length - MAX_LIST} 条也对不上：照上面的办法整组核对一遍再写。`,
      ]
    : bad

/** 沿用的 codeRefs 没有快照、按现在的文件又对不上时补一句：不传不等于去掉 */
const CARRIED_REF =
  '这一段是档案里沿用上一版的（这次没传 codeRefs，不传就是照旧沿用）：按现在的文件重写整组 codeRefs，不需要了传 codeRefs: []。'

/** 编号对不上、而引用它的那组是沿用上一版的：说清是哪组没传、要一起改 */
function carriedRefsHint(c: BugCase, carried: (k: string) => boolean): string {
  const old = (
    [
      ['chain', c.chain.length],
      ['hypotheses', c.hypotheses.length],
    ] as const
  )
    .filter(([k, n]) => n && carried(k))
    .map(([k]) => k)
  if (!old.length) return ''
  return `（${old.join('、')} 这次没传，是档案里沿用上一版的，还引用着旧编号：换了 quotes / codeRefs 就把 ${old.join('、')} 按新编号整组重写一起传。）`
}

/** 证据链、假设引用的编号要存在；构造数据复现时，已排除的假设要有日志或命令输出原文（F8） */
function refsProblem(c: BugCase): string {
  const ids = new Set([...c.quotes.map((q) => q.id), ...c.codeRefs.map((r) => r.id)].filter(Boolean))
  const bad = [...c.chain.flatMap((x) => x.refs), ...c.hypotheses.flatMap((h) => h.refs)].filter((r) => !ids.has(r))
  if (bad.length)
    return `这些引用编号在 quotes、codeRefs 里没有：${[...new Set(bad)].join('、')}。先在 quotes / codeRefs 里写上，再用编号引用。`
  const hard = new Set(c.quotes.filter((q) => q.kind === 'log' || q.kind === 'run').map((q) => q.id))
  if (c.reproKind === 'constructed') {
    const weak = c.hypotheses.filter((h) => h.status === 'excluded' && !h.refs.some((r) => hard.has(r)))
    if (weak.length)
      return `复现用的是构造的数据（reproKind: constructed），只能说明「这样也能算出来」，不能排除别的假设：${weak.map((h) => h.id || h.text.slice(0, 20)).join('、')} 的依据要引用用户日志或命令输出原文（refs），没有就标 open，下一轮加日志确认。`
  }
  return ''
}

/** 卡片要一眼看懂（用户 2026-12-03 定）：根因一句、因果分步、排除依据进假设表。只提醒，不拒收 */
function causeShape(c: BugCase): string[] {
  const out: string[] = []
  const n = [...c.rootCause.trim()].length
  if (n > 200)
    out.push(`rootCause 写了 ${n} 个字：只留一句技术结论（条件、文件:行、做错了什么、现象），因果的每一步拆进 chain。`)
  if (/说明(问题)?不是|而不是|排除了?/.test(c.rootCause))
    out.push(
      'rootCause 里有排除别的方向的话：写进 hypotheses（status: excluded，basis 写依据），报告上单列「为什么不是别的」。',
    )
  if (c.chain.length && c.chain.length < 3)
    out.push(
      'chain 只有 {n} 步：按发生顺序拆成 3–6 步（触发 → 中间环节 → 出错点 → 连锁 → 现象），每步一句话。'.replace(
        '{n}',
        String(c.chain.length),
      ),
    )
  return out
}

/** 提醒（不拒收，写进回执）：已证实的结论用了猜测的词、出错点没有代码和日志原文 */
function reminders(c: BugCase, phase: string): string[] {
  const out: string[] = []
  if (c.confirmed && (phase === 'cause' || phase === 'plan')) {
    const text = [c.rootCause, ...c.chain.map((x) => x.text)].join('\n')
    const words = VAGUE.filter((w) => text.includes(w))
    if (words.length)
      out.push(
        `根因和证据链里有「${words.join('、')}」：已证实的结论不用猜测的词；没证实的写成「假设：……，用 X 确认」。`,
      )
  }
  if (phase === 'cause' || phase === 'plan') out.push(...causeShape(c))
  if (phase === 'cause') {
    const fault = c.chain.find((x) => x.step === 'fault')
    const kinds = new Map<string, string>([
      ...c.quotes.map((q) => [q.id, q.kind] as [string, string]),
      ...c.codeRefs.map((r) => [r.id, 'code'] as [string, string]),
    ])
    const has = (k: string) => !!fault?.refs.some((r) => kinds.get(r) === k)
    if (fault && (!has('code') || !(has('log') || has('run'))))
      out.push(
        '证据链的出错点最好引用一段代码（codeRefs）和一条证明走了这个分支的日志或命令输出原文（quotes），refs 写编号。',
      )
  }
  return out
}

/**
 * 提交人以版本记录为准（用户 2026-11-10 定：有版本管理就要给出是谁提交的）：能取到就用面板取的覆盖 Agent 写的，
 * 标成已核对；取不到（P4、SVN、提交号写错）保留 Agent 写的，不标
 */
function verifyAuthor(a: NonNullable<BugCase['attribution']>, src?: BugSource) {
  a.verified = undefined
  const rev = a.change.trim()
  if (!src?.commit || !/^[\w./~^@-]{4,80}$/.test(rev)) return
  const got = src.commit(rev)
  if (!got?.author) return
  a.author = got.author
  a.date = got.date || a.date
  a.title = got.title || a.title
  a.verified = true
}

/** 引入那次改动的 diff：只留碰到出错点那几行原文的段落，取不到就空 */
function attributionDiff(c: BugCase, src: BugSource): string {
  const a = c.attribution
  const fault = c.codeRefs.find((r) => r.role === 'fault') ?? c.codeRefs[0]
  if (!a?.change.trim() || !fault || !src.show || !/^[\w./~^@-]{4,80}$/.test(a.change.trim())) return ''
  const raw = src.show(a.change.trim(), fault.file)
  if (!raw?.trim()) return ''
  const hunks = raw.split(/\n(?=@@ )/).filter((h) => h.startsWith('@@ '))
  const keys = fault.marks.map((m) => m.text.trim()).filter(Boolean)
  const snap = (fault.snapshot?.text ?? '')
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.length > 3)
  const hit = hunks.filter((h) => keys.some((k) => h.includes(k)) || snap.some((l) => h.includes(l)))
  return (hit.length ? hit : hunks.slice(0, 2)).join('\n').slice(0, 8000)
}

/** 最近一份根因 / 方案里取过快照的代码：修完以后那几行变了，验证这一版沿用它，不重新取 */
const causeRefs = (list: Diagnosis[]) =>
  [...list]
    .reverse()
    .find((d) => (phaseOf(d) === 'cause' || phaseOf(d) === 'plan') && d.codeRefs.some((r) => r.snapshot))

/**
 * 验证这一版：根因那一版每段代码的快照和现在的代码对照（设计稿 4.4「验证页实际改动」）。
 * 现在的位置按快照的头尾两行在原位置附近找；临时日志两边都不算
 */
export function fixDiffs(list: Diagnosis[], src: BugSource): Diagnosis['fixDiffs'] {
  const cause = causeRefs(list)
  if (!cause) return []
  const out: Diagnosis['fixDiffs'] = []
  for (const r of cause.codeRefs) {
    if (!r.snapshot || r.role === 'expected') continue
    const content = src.read(r.file)
    if (content === undefined) continue
    const now = linesOf(content)
    const was = r.snapshot.text.split('\n')
    const find = (text: string, from: number) => {
      for (let k = 0; k < 200; k++)
        for (const n of [from + k, from - k]) if (n >= 0 && n < now.length && now[n] === text) return n
      return -1
    }
    const a = find(was[0], r.start - 1)
    const b = a < 0 ? -1 : find(was[was.length - 1], a + was.length - 1)
    const window = a >= 0 && b >= a ? now.slice(a, b + 1) : now.slice(r.start - 1, r.start - 1 + was.length + 10)
    const keep = (ls: string[]) => ls.filter((l) => !l.includes(TEMP_LOG)).join('\n')
    const ops = lineDiff(keep(was), keep(window))
    if (!ops.some((o) => o.op !== 'same')) continue
    const left = keep(was).split('\n')
    const diff = ops
      .map((o) => (o.op === 'same' ? ` ${left[o.a]}` : o.op === 'del' ? `-${o.text}` : `+${o.text}`))
      .join('\n')
    out.push({ id: r.id, file: r.file, diff: diff.slice(0, 8000) })
  }
  return out
}

/**
 * 交报告时取原文、核对（submitDiagnosis 调）：改的是草稿 c（快照、校准后的行号、日志原文）。
 * 没有宿主（单测、导入的对话）时只核对编号，不取快照
 */
export function resolveSources(
  c: BugCase,
  ctx: {
    list: Diagnosis[]
    messages: TaskMessage[]
    phase: string
    src?: BugSource
    now: string
    /** 这一轮写了的档案字段（update_bug_case 记的、交报告时直接带的）；没给时当全写了（单测、导入）。没写的是沿用上一版的 */
    given?: ReadonlySet<string>
  },
): Resolved {
  const notes: string[] = []
  // 对不上的全列出来，不碰到第一处就停：改一处退一次，几处就要来回好几轮
  const errors: string[] = []
  const src = ctx.src
  const carried = (k: string) => !!ctx.given && !ctx.given.has(k)
  if (ctx.phase === 'fix' || ctx.phase === 'verify') {
    // 已经修完：出错点那几行变了，代码沿用根因那一版的快照（marks.text 在现在的文件里多半找不到了）
    const cause = causeRefs(ctx.list)
    c.codeRefs = cause ? structuredClone(cause.codeRefs) : c.codeRefs.map((r) => ({ ...r, snapshot: undefined }))
  } else if (src) {
    c.codeRefs = legacyRef(c)
    // 档案里沿用的、早先交报告时已经核对过取了快照的：不按现在的文件重核。
    // 实跑 2026-11-25：修完验证后再出第 2 版方案，修复删掉了临时日志、行号挪了 29 行，
    // 沿用的 C2 按现在的文件对不上，Agent 不传 codeRefs 也照样被退回，连退三次停下
    const keep = carried('codeRefs') && carried('codeRef')
    const bad = c.codeRefs.map((r) => (keep && r.snapshot ? '' : resolveRef(r, src, notes, ctx.now))).filter(Boolean)
    // 沿用的那句说一遍就够：它说的是整组
    errors.push(...firstFew(bad, 'codeRefs').map((x, i, all) => (keep && i === all.length - 1 ? x + CARRIED_REF : x)))
  } else for (const r of c.codeRefs) r.snapshot = undefined
  // 沿用的日志引用同理：早先某一版里原样交过（已核对）的不再按现在的日志文件重核（日志会轮转、被覆盖）
  const qctx: QuoteCtx = { list: ctx.list, messages: ctx.messages, notes, src, carried: carried('quotes') }
  const badQuotes = c.quotes.map((q) => resolveQuote(q, qctx)).filter(Boolean)
  errors.push(...firstFew(badQuotes, 'quotes'))
  const refs = refsProblem(c)
  if (refs) errors.push(refs + carriedRefsHint(c, carried))
  // 自证（ADR 0092）：核关键值、取测试报告的结论和环境。原文自己就没核过时不查：查出来的都是它连带的
  const self =
    !badQuotes.length &&
    resolveSelfChecks(c, { list: ctx.list, messages: ctx.messages, carried: carried('selfChecks') }, notes)
  if (self) errors.push(self)
  if (errors.length) return { errors, notes }
  if (c.attribution) {
    c.attribution.diff = (src && attributionDiff(c, src)) || undefined
    verifyAuthor(c.attribution, src)
  }
  notes.push(...reminders(c, ctx.phase))
  return { errors, notes }
}

/** 日志计划的一处在用户贴的日志里出现了几次、第一次在哪一行（设计稿 3.2 的命中表） */
export type LogHit = { point: BugLogPoint; count: number; first?: { line: number; text: string } }

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** 按 `[排查-主题] L<n>` 的编号数：日志行里有前缀、前缀后面有这个编号（L1 不会算进 L12） */
export function logHits(logs: string, plan: BugLogPoint[]): LogHit[] {
  const lines = linesOf(logs)
  return plan
    .filter((p) => p.id.trim())
    .map((point) => {
      const re = new RegExp(`(^|[^A-Za-z0-9])${esc(point.id.trim())}(?![0-9A-Za-z])`)
      let count = 0
      let first: LogHit['first']
      lines.forEach((l, i) => {
        const at = l.indexOf(TEMP_LOG)
        if (at < 0 || !re.test(l.slice(at))) return
        count++
        first ??= { line: i + 1, text: l.trimEnd() }
      })
      return { point, count, first }
    })
}

/** 结果怎么判里写了可核对条件（match）的几项，这次日志对上了哪几项；没写条件的不判 */
export function outcomeMatches(c: BugCollect | undefined, hits: LogHit[]): (boolean | undefined)[] {
  return (c?.outcomes ?? []).map((o) => {
    if (!o.match?.point.trim()) return undefined
    const h = hits.find((x) => x.point.id.trim().toUpperCase() === o.match!.point.trim().toUpperCase())
    return h ? h.count > 0 === o.match.seen : undefined
  })
}
