/**
 * Agent 抄的原文和实际内容差一点点时，由面板换成实际的写法（报告 B4，2026-12-23）：空白多少、省略号、grep 打出来的行号前缀、
 * 截断处自己补的括号。以前这些都原样退回，它再抄一遍才过；样本里 27 次退回有 7 次是这一类。
 * 换上去的永远是来源里真有的字：来源里没有的（把 n > max 抄成 n >= max）照旧对不上、退回，那是看错了代码不是格式问题。
 * 只放纯函数
 */
import { TEMP_LOG } from './cleanup.ts'

const norm = (s: string) => s.replace(/\s+/g, ' ').trim()
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** 不计较空白的匹配：词和词之间要有空白，词和符号之间可有可无；ci 时不分大小写（只给日志里的关键值用） */
export function looseRe(want: string, ci = false): RegExp | undefined {
  const parts = want.match(/[\p{L}\p{N}_$]+|[^\s\p{L}\p{N}_$]/gu)
  if (!parts) return undefined
  const word = /^[\p{L}\p{N}_$]/u
  const src = parts.map((p, i) => (i && word.test(p) && word.test(parts[i - 1]) ? `\\s+${esc(p)}` : `\\s*${esc(p)}`))
  return new RegExp(src.join('').replace(/^\\s\*/, ''), ci ? 'iu' : 'u')
}

/** text 里 want 的实际写法：逐字有就是它自己，只差空白（ci 时还有大小写）就返回实际那一段，都没有返回空串 */
export function actualText(text: string, want: string, ci = false): string {
  if (!want.trim()) return ''
  if (text.includes(want)) return want
  return looseRe(want, ci)?.exec(text)?.[0] ?? ''
}

/** 写了省略号的：拆开取最长的一段（太短的认不准，不用） */
function longestPiece(want: string): string {
  const parts = want.split(/…|\.{3,}/).map((x) => x.trim().replace(/[,，、;；]+$/, ''))
  if (parts.length < 2) return ''
  const best = parts.reduce((a, b) => (b.length > a.length ? b : a))
  return best.length >= 8 ? best : ''
}

/** 标记的那一行找不到原文时，先往上下各找这么多行（临时日志把行号挤偏了） */
const NEAR = 5
/** 同样的写法在文件里有好几处时，最多偏这么多行才敢认最近的那一处；只有一处的不限远近 */
const FAR = 60

/**
 * 代码里标出来的那几个字实际在哪一行、实际怎么写：先看写的那一行和附近几行，再看整个文件。
 * 整个文件里只有一处的直接认，有几处的取最近、且不太远的一处；找不到返回 undefined
 */
export function locateMark(lines: string[], line: number, text: string): { line: number; text: string } | undefined {
  const at = (n: number, want: string) =>
    n >= 1 && n <= lines.length && !lines[n - 1].includes(TEMP_LOG) ? actualText(lines[n - 1], want) : ''
  for (const want of [text, longestPiece(text)]) {
    if (!want) continue
    for (let k = 0; k <= NEAR; k++)
      for (const n of k ? [line + k, line - k] : [line]) {
        const got = at(n, want)
        if (got) return { line: n, text: got }
      }
    // 太短的字到处都有，只在附近找
    if (want.trim().length < 6) continue
    const hits = lines.map((_, i) => i + 1).filter((n) => at(n, want))
    const best = hits.sort((a, b) => Math.abs(a - line) - Math.abs(b - line))[0]
    if (best && (hits.length === 1 || Math.abs(best - line) <= FAR)) return { line: best, text: at(best, want) }
  }
  return undefined
}

/** grep / rg / cat -n 打在每行前面的位置：`123:`、`a/b.log:123:`、`  123→`、`123<Tab>` */
const LINE_PREFIX = /^\s*(?:\S*?[^\s\d:]\S*?:)?\d+\s?[:\-→\t]\s?/

/** 结尾不一样时至少要对上这么多才认（多半是在截断处自己补了括号） */
const MIN_HEAD = 0.8

/**
 * 命令输出的原文：outputs 是这个对话里每次工具输出（已空白归一）对应的原始文本。
 * 整段逐字有就原样用；没有就在同一次输出里按行对（去掉搜索命令打的行号前缀，中间隔着别的行也认），
 * 单独一行结尾不一样时截到对得上的地方。都不行返回 undefined（贴的不是实际跑出来的）。
 * text 是该用的原文，cut 为真说明截过
 */
export function fitOutput(text: string, outputs: readonly string[]): { text: string; cut: boolean } | undefined {
  const want = norm(text)
  if (outputs.some((o) => norm(o).includes(want))) return { text, cut: false }
  const rows = text.split(/\r\n?|\n/).filter((l) => l.trim())
  for (const o of outputs) {
    const have = o.split(/\r\n?|\n/).map((l) => norm(l))
    const bare = have.map((l) => norm(l.replace(LINE_PREFIX, '')))
    let from = 0
    let cut = false
    const got: string[] = []
    for (const row of rows) {
      const w = norm(row)
      let i = have.findIndex((l, n) => n >= from && (l.includes(w) || bare[n].includes(w)))
      let use = row
      if (i < 0) {
        const head = w.slice(0, Math.ceil(w.length * MIN_HEAD))
        i = head.length >= 20 ? have.findIndex((l, n) => n >= from && l.includes(head)) : -1
        if (i < 0) break
        let end = head.length
        while (end < w.length && have[i].includes(w.slice(0, end + 1))) end++
        use = w.slice(0, end)
        cut = true
      }
      got.push(use)
      from = i + 1
    }
    if (got.length === rows.length && rows.length) return { text: cut ? got.join('\n') : text, cut }
  }
  return undefined
}
