/**
 * 两份内容的统一差异（不依赖 git）：写法和 `git diff` 一样（文件头、`@@ -行,数 +行,数 @@`、「结尾没有换行」），
 * 差异窗口、工作总结取代码都按这个样子读。没有 git 快照的项目（P4、SVN、没有版本管理）的每轮改动用它（server/turn/keep/）。
 * null 是没有这个文件（新建之前、删掉之后）
 */
import { decodeText } from '../attachments.ts'
import { lineMatches } from './line-match.ts'

const UTF16 = { 'utf-16le': [0xff, 0xfe], 'utf-16be': [0xfe, 0xff] } as const

/** 开头带 UTF-16 标记的是哪一种；不是返回 undefined */
export const utf16Of = (b: Buffer): keyof typeof UTF16 | undefined =>
  b[0] === 0xff && b[1] === 0xfe ? 'utf-16le' : b[0] === 0xfe && b[1] === 0xff ? 'utf-16be' : undefined

/** 解成文字，只用来显示和数行，不拿来写回：UTF-8、GBK、带标记的 UTF-16 都认；是二进制返回 undefined */
export function textOf(b: Buffer): string | undefined {
  const wide = utf16Of(b)
  if (wide) return new TextDecoder(wide).decode(b)
  return decodeText(b) ?? (b.includes(0) ? undefined : b.toString('latin1'))
}

/** 按行切开，不带换行符；cut 是最后一行没有换行 */
function linesOf(text: string) {
  if (!text) return { lines: [] as string[], cut: false }
  const lines = text.split('\n')
  const cut = lines.at(-1) !== ''
  if (!cut) lines.pop()
  return { lines, cut }
}

interface Hunk {
  a: number
  b: number
  rows: { kind: ' ' | '-' | '+'; text: string; last: boolean }[]
}

function compare(before: string, after: string) {
  const A = linesOf(before)
  const B = linesOf(after)
  // 最后一行有没有换行也是改动：给没有换行的那一行加个记号，两边不一样时就对不上
  const mark = (x: { lines: string[]; cut: boolean }) =>
    x.cut ? [...x.lines.slice(0, -1), `${x.lines.at(-1)}\0`] : x.lines
  return { A, B, same: lineMatches(mark(A), mark(B)) }
}

/** 加了几行、删了几行；二进制的都是 0 */
export function countLines(before: Buffer | null, after: Buffer | null): { add: number; del: number } {
  const a = before ? textOf(before) : ''
  const b = after ? textOf(after) : ''
  if (a === undefined || b === undefined) return { add: 0, del: 0 }
  const { A, B, same } = compare(a, b)
  return { add: B.lines.length - same.length, del: A.lines.length - same.length }
}

/** 一个文件的统一差异；一样返回空串 */
export function unifiedDiff(file: string, before: Buffer | null, after: Buffer | null, context = 3): string {
  if (before === null ? after === null : after !== null && before.equals(after)) return ''
  const head = [`diff --git a/${file} b/${file}`]
  if (before === null) head.push('new file mode 100644')
  if (after === null) head.push('deleted file mode 100644')
  const a = before ? textOf(before) : ''
  const b = after ? textOf(after) : ''
  if (a === undefined || b === undefined) return [...head, `Binary files a/${file} and b/${file} differ`].join('\n')
  const { A, B, same } = compare(a, b)
  const hunks = hunksOf(A, B, same, context)
  if (!hunks.length) return head.length > 1 ? head.join('\n') : ''
  const out = [
    ...head,
    `--- ${before === null ? '/dev/null' : `a/${file}`}`,
    `+++ ${after === null ? '/dev/null' : `b/${file}`}`,
  ]
  for (const h of hunks) {
    const n = (k: '-' | '+') => h.rows.filter((r) => r.kind === ' ' || r.kind === k).length
    // 一边一行都没有时，行号写它前面那一行（git 的写法）
    const at = (from: number, count: number) => `${count ? from + 1 : from},${count}`
    out.push(`@@ -${at(h.a, n('-'))} +${at(h.b, n('+'))} @@`)
    for (const r of h.rows) {
      out.push(`${r.kind}${r.text}`)
      if (r.last) out.push('\\ No newline at end of file')
    }
  }
  return out.join('\n')
}

function hunksOf(
  A: ReturnType<typeof linesOf>,
  B: ReturnType<typeof linesOf>,
  same: [number, number][],
  context: number,
): Hunk[] {
  const out: Hunk[] = []
  let cur: Hunk | undefined
  const lastA = A.cut ? A.lines.length - 1 : -1
  const lastB = B.cut ? B.lines.length - 1 : -1
  let i = 0
  let j = 0
  const keep = (from: number, to: number) => {
    for (let k = from; k < to; k++)
      cur!.rows.push({ kind: ' ', text: A.lines[i + k], last: i + k === lastA && j + k === lastB })
  }
  // 逐段走：一段连着没改的行，后面跟着一段改动
  const stops = [...same, [A.lines.length, B.lines.length] as [number, number]]
  let at = 0
  while (at < stops.length) {
    // 从 i、j 起连着对上的行数
    let run = 0
    while (at < same.length && same[at][0] === i + run && same[at][1] === j + run) {
      run++
      at++
    }
    const [x, y] = stops[Math.min(at, stops.length - 1)]
    const changed = x > i + run || y > j + run
    if (cur) {
      // 两处改动离得近就并成一块，中间没改的行都留着
      if (changed && run <= context * 2) keep(0, run)
      else {
        keep(0, Math.min(run, context))
        cur = undefined
      }
    }
    if (!changed) break
    if (!cur) {
      const lead = Math.min(run, context)
      cur = { a: i + run - lead, b: j + run - lead, rows: [] }
      out.push(cur)
      keep(run - lead, run)
    }
    for (let k = i + run; k < x; k++) cur.rows.push({ kind: '-', text: A.lines[k], last: k === lastA })
    for (let k = j + run; k < y; k++) cur.rows.push({ kind: '+', text: B.lines[k], last: k === lastB })
    i = x
    j = y
  }
  return out
}
