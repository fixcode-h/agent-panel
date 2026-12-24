/**
 * 按原文改 TOML 配置文件（ADR 0113）：在末尾接上面板自己的一张表，撤时只删这张表（连同子表）。
 * 不用 mcp-store 的 writeToml：那边会压空行、丢结尾换行，而且按「一行一行以 [ 开头」认表头，
 * 多行字符串里写着 [xx] 会认错。CLI 自己后来往文件里加的表（项目信任、界面设置）插在我们后面也不能带走。
 *
 * 全是纯函数，服务端和清理脚本用同一份。这里的解析按 TOML 1.0 走：读不通就抛错、不写
 */
import { isDeepStrictEqual } from 'node:util'
import { cutRange, newlineOf } from '../../../shared/mounts/cut.ts'
import { FileError } from './errors.ts'

type Table = { [k: string]: unknown }

export interface Statement {
  kind: 'kv' | 'table' | 'array'
  key: string[]
  value?: unknown
  /** 这一条所在行的开头和下一行的开头（含行尾注释和换行） */
  from: number
  to: number
  /** 键值归哪个表头 */
  header: string[]
}

const isTable = (v: unknown): v is Table => !!v && typeof v === 'object' && !Array.isArray(v) && !(v instanceof Bare)
/** 日期时间这类不展开的值：留原文，比较时按原文比 */
class Bare {
  readonly raw: string
  constructor(raw: string) {
    this.raw = raw
  }
}

const ESC: Record<string, string> = { b: '\b', t: '\t', n: '\n', f: '\f', r: '\r', e: '\x1b', '"': '"', '\\': '\\' }
const NUMBER = /^[+-]?(?:0x[\da-f_]+|0o[0-7_]+|0b[01_]+|(?:\d[\d_]*)(?:\.\d[\d_]*)?(?:e[+-]?\d[\d_]*)?|inf|nan)$/i
const DATE =
  /^\d{4}-\d\d-\d\d(?:[Tt ]\d\d:\d\d(?::\d\d(?:\.\d+)?)?(?:[Zz]|[+-]\d\d:\d\d)?)?|^\d\d:\d\d(?::\d\d(?:\.\d+)?)?/

class Reader {
  i: number
  readonly text: string
  readonly comments: { from: number; text: string }[] = []
  /** 内联表、写在等号后面的数组写完就封口，不能再从外面往里加：接上去的话整份配置读不通，CLI 起不来 */
  readonly sealed = new WeakSet<object>()
  constructor(text: string) {
    this.text = text
    this.i = text.startsWith('\ufeff') ? 1 : 0
  }

  /** 报错原文用英文，和 JSON.parse 的一样：两种都作为「哪里错」原样显示 */
  fail(why: string): never {
    const line = this.text.slice(0, this.i).split('\n').length
    throw new FileError('unreadable', `${why} (line ${line})`)
  }

  spaces() {
    while (this.text[this.i] === ' ' || this.text[this.i] === '\t') this.i++
  }

  comment() {
    if (this.text[this.i] !== '#') return
    const end = this.text.indexOf('\n', this.i)
    const to = end < 0 ? this.text.length : end
    this.comments.push({ from: this.i, text: this.text.slice(this.i, to).trimEnd() })
    this.i = to
  }

  /** 空白、换行、注释都跳过（数组里、两条之间） */
  blank() {
    for (;;) {
      while (/\s/.test(this.text[this.i] ?? '')) this.i++
      if (this.text[this.i] !== '#') return
      this.comment()
    }
  }

  /** 一条写完之后这一行不能再有别的 */
  endOfLine() {
    this.spaces()
    this.comment()
    if (this.text.startsWith('\r\n', this.i)) this.i += 2
    else if (this.text[this.i] === '\n') this.i++
    else if (this.i < this.text.length) this.fail('unexpected text after the value')
  }

  string(): string {
    const q = this.text[this.i]
    const long = this.text.startsWith(q.repeat(3), this.i)
    this.i += long ? 3 : 1
    if (long) this.i += /^\r?\n/.exec(this.text.slice(this.i, this.i + 2))?.[0].length ?? 0
    let out = ''
    for (;;) {
      const c = this.text[this.i]
      if (c === undefined || (!long && c === '\n')) this.fail('unterminated string')
      if (c === q && (!long || this.text.startsWith(q.repeat(3), this.i))) {
        // 三引号的结尾前面还能再贴一两个引号，算内容
        if (long)
          while (this.text[this.i + 3] === q) {
            out += q
            this.i++
          }
        this.i += long ? 3 : 1
        return out
      }
      if (c === '\\' && q === '"') out += this.escape(long)
      else {
        out += c
        this.i++
      }
    }
  }

  private escape(long: boolean): string {
    const c = this.text[this.i + 1]
    const hex = c === 'u' ? 4 : c === 'U' ? 8 : c === 'x' ? 2 : 0
    if (hex) {
      const code = this.text.slice(this.i + 2, this.i + 2 + hex)
      const n = Number.parseInt(code, 16)
      if (!new RegExp(`^[\\da-fA-F]{${hex}}$`).test(code) || n > 0x10ffff) this.fail(`invalid escape \\${c}${code}`)
      this.i += 2 + hex
      return String.fromCodePoint(n)
    }
    if (c in ESC) {
      this.i += 2
      return ESC[c]
    }
    // 多行字符串里行尾的反斜杠：接上下一行，跳过中间的空白
    const skip = long ? /^\\[ \t]*\r?\n\s*/.exec(this.text.slice(this.i))?.[0].length : undefined
    if (!skip) this.fail(`invalid escape \\${c ?? ''}`)
    this.i += skip
    return ''
  }

  key(): string[] {
    const out: string[] = []
    for (;;) {
      this.spaces()
      const c = this.text[this.i]
      if (c === '"' || c === "'") out.push(this.string())
      else {
        const bare = /^[\w-]+/.exec(this.text.slice(this.i, this.i + 200))?.[0]
        if (!bare) this.fail('expected a key')
        out.push(bare)
        this.i += bare.length
      }
      this.spaces()
      if (this.text[this.i] !== '.') return out
      this.i++
    }
  }

  value(): unknown {
    const c = this.text[this.i]
    if (c === '"' || c === "'") return this.string()
    if (c === '[') return this.list()
    if (c === '{') return this.inline()
    const rest = this.text.slice(this.i, this.i + 80)
    const raw = DATE.exec(rest)?.[0] ?? /^[^\s,\]}#]+/.exec(rest)?.[0] ?? ''
    this.i += raw.length
    if (raw === 'true' || raw === 'false') return raw === 'true'
    if (DATE.test(raw)) return new Bare(raw)
    if (!NUMBER.test(raw)) this.fail('invalid value')
    const plain = raw.replaceAll('_', '')
    return /^[+-]?(inf|nan)$/i.test(plain) ? new Bare(plain) : Number(plain)
  }

  private list(): unknown[] {
    const out: unknown[] = []
    this.i++
    for (;;) {
      this.blank()
      if (this.text[this.i] === ']') break
      if (this.i >= this.text.length) this.fail('unterminated array')
      out.push(this.value())
      this.blank()
      if (this.text[this.i] === ',') this.i++
      else if (this.text[this.i] !== ']') this.fail('expected , or ] in the array')
    }
    this.i++
    this.sealed.add(out)
    return out
  }

  private inline(): Table {
    const out: Table = {}
    this.i++
    for (;;) {
      this.blank()
      if (this.text[this.i] === '}') break
      if (this.i >= this.text.length) this.fail('unterminated inline table')
      const key = this.key()
      if (this.text[this.i] !== '=') this.fail('expected = after the key')
      this.i++
      this.spaces()
      this.assign(out, key, this.value())
      this.blank()
      if (this.text[this.i] === ',') this.i++
      else if (this.text[this.i] !== '}') this.fail('expected , or } in the inline table')
    }
    this.i++
    this.sealed.add(out)
    return out
  }

  /** 走到某一层（没有就建）；走到数组表时进最后一项 */
  down(root: Table, key: string[]): Table {
    let t = root
    for (const k of key) {
      if (!Object.hasOwn(t, k)) t[k] = {}
      const next = Array.isArray(t[k]) ? (t[k] as unknown[]).at(-1) : t[k]
      if (!isTable(next) || this.sealed.has(next)) this.fail(`${key.join('.')} is already defined as another value`)
      t = next
    }
    return t
  }

  assign(root: Table, key: string[], value: unknown) {
    const t = this.down(root, key.slice(0, -1))
    if (Object.hasOwn(t, key.at(-1)!)) this.fail(`duplicate key ${key.join('.')}`)
    t[key.at(-1)!] = value
  }
}

export interface Doc {
  root: Table
  list: Statement[]
  comments: { from: number; text: string }[]
}

/** 整份读成对象和一条条语句（各自在原文的哪一段） */
export function read(text: string): Doc {
  const r = new Reader(text)
  const root: Table = {}
  const list: Statement[] = []
  const seen = new Set<string>()
  let header: string[] = []
  let current = root
  for (;;) {
    r.blank()
    if (r.i >= text.length) return { root, list, comments: r.comments }
    const from = text.lastIndexOf('\n', r.i - 1) + 1
    if (text[r.i] === '[') {
      const many = text[r.i + 1] === '['
      r.i += many ? 2 : 1
      const key = r.key()
      if (!text.startsWith(many ? ']]' : ']', r.i)) r.fail('unterminated table header')
      r.i += many ? 2 : 1
      r.endOfLine()
      if (many) {
        const up = r.down(root, key.slice(0, -1))
        const last = key.at(-1)!
        if (Object.hasOwn(up, last) && (!Array.isArray(up[last]) || r.sealed.has(up[last])))
          r.fail(`${key.join('.')} is already defined as another value`)
        ;((up[last] ??= []) as unknown[]).push({})
        // 数组表的新一项里，子表可以再出现一遍
        for (const s of seen) if (s.startsWith(`${JSON.stringify(key).slice(0, -1)},`)) seen.delete(s)
      } else {
        const id = JSON.stringify(key)
        if (seen.has(id)) r.fail(`duplicate table [${key.join('.')}]`)
        seen.add(id)
      }
      header = key
      current = r.down(root, key)
      list.push({ kind: many ? 'array' : 'table', key, from, to: r.i, header })
      continue
    }
    const key = r.key()
    if (text[r.i] !== '=') r.fail('expected = after the key')
    r.i++
    r.spaces()
    const value = r.value()
    r.assign(current, key, value)
    r.endOfLine()
    list.push({ kind: 'kv', key, value, from, to: r.i, header })
  }
}

/** 整份读成对象；读不通抛错（写明第几行） */
export const parseTomlText = (text: string): Table => read(text).root

/** 表名的写法拆成各段：mcp_servers."my server" → ['mcp_servers', 'my server'] */
export function tablePath(name: string): string[] {
  const r = new Reader(name)
  const out = r.key()
  if (r.i < name.length) r.fail(`invalid table name ${name}`)
  return out
}

export const pick = (root: unknown, path: string[]) =>
  path.reduce<unknown>((v, k) => (isTable(v) && Object.hasOwn(v, k) ? v[k] : undefined), root)
/** 这个名字现在的内容（不管是写成表头、点号键还是内联表）；没有为 undefined */
export const tomlAt = (text: string, table: string) => pick(parseTomlText(text), tablePath(table))

export const under = (key: string[], path: string[]) => path.every((k, i) => key[i] === k)

export interface TomlWrite {
  table: string
  /** 写进去的原文（换行跟着文件走） */
  text: string
  pad: number
}

export interface Span {
  from: number
  to: number
}

/** 表在文件里的那几段：面板写的是连着的一段，CLI 重排过时可能拆开 */
function ranges(text: string, w: TomlWrite): Span[] {
  const path = tablePath(w.table)
  const doc = read(text)
  const ours = doc.list.filter((s) => under(s.header, path))
  // 一个字没动、别处也没有后加的子表时直接按原文找，连注释一起
  const body = onFile(w.text, text)
  const at = text.startsWith(body) ? 0 : text.indexOf(`\n${body}`) + 1
  const end = at + body.length
  const found = at > 0 || text.startsWith(body)
  if (found && ours.length && ours.every((s) => s.from >= at && s.to <= end)) return [{ from: at, to: end }]
  const out: Span[] = []
  for (const s of ours) {
    const last = out.at(-1)
    // 中间只隔着空行、注释（没有别的表）就算同一段
    if (last && !doc.list.some((x) => x.from >= last.to && x.to <= s.from)) last.to = s.to
    else out.push({ from: s.from, to: s.to })
  }
  return withMark(text, out, markOf(w.text))
}

/** 表头上面那一行说明是面板写的（见 markOf），跟着一起删 */
export function withMark(text: string, spans: Span[], mark: string): Span[] {
  for (const r of spans) {
    const above = lineAbove(text, r.from)
    if (mark && r.from > 0 && text.slice(above, r.from).trimEnd() === mark) r.from = above
  }
  return spans
}

/** 账上记的原文换成文件现在的换行：编辑器把整份换过 CRLF / LF 也算一个字没动 */
const onFile = (block: string, text: string) => block.replace(/\r?\n/g, newlineOf(text))

/** 上一行从哪开始；文件开头的 BOM 不算在那一行里 */
export const lineAbove = (text: string, from: number) => {
  const at = text.lastIndexOf('\n', from - 2) + 1
  return at === 0 && text.startsWith('\ufeff') ? 1 : at
}

/** 文件里带着这一行注释的表（账本丢了时认出哪些是面板写的），名字按原文的写法 */
export function markedTables(text: string, mark: string): string[] {
  return read(text)
    .list.filter((s) => s.kind === 'table')
    .filter((s) => text.slice(lineAbove(text, s.from), s.from).trimEnd() === mark)
    .map((s) => /^\s*\[(.*?)\]\s*(?:#.*)?$/.exec(text.slice(s.from, s.to).trimEnd())?.[1].trim() ?? '')
    .filter(Boolean)
}

/** 面板写的那一段开头的注释行；没有为空 */
export const markOf = (block: string) => /^#[^\r\n]*/.exec(block)?.[0].trimEnd() ?? ''

/** 这张表现在还是不是面板写的那份：换了排版不算，多一个键、多一行注释都算改过 */
export function tomlTableState(text: string, w: TomlWrite): 'ok' | 'missing' | 'changed' {
  const now = tomlAt(text, w.table)
  if (now === undefined) return 'missing'
  if (!isDeepStrictEqual(now, tomlAt(w.text, w.table))) return 'changed'
  const spans = ranges(text, w)
  // 内容一样，但不是写成表头的样子（点号键、内联表）：拆不出来，当成改过
  if (!spans.length) return 'changed'
  return addedNotes(text, spans, w.text) ? 'changed' : 'ok'
}

/** 这几段里有没有原来没有的注释：用户加的，撤的时候会一起没掉，也算改过 */
export function addedNotes(text: string, spans: readonly Span[], block: string): boolean {
  const own = new Set(read(block).comments.map((c) => c.text))
  return read(text).comments.some((c) => !own.has(c.text) && spans.some((r) => c.from >= r.from && c.from < r.to))
}

const withNewline = (block: string, nl: string) => `${block.trimEnd()}\n`.replace(/\r?\n/g, nl)

/** 接在末尾，中间空一行；返回要记进账里的原文和补的换行数 */
export function stick(text: string, table: string, block: string): { text: string; write: TomlWrite } {
  const nl = newlineOf(text)
  const body = withNewline(block, nl)
  const pad = text.replace(/^\ufeff/, '') === '' ? 0 : text.endsWith('\n') ? 1 : 2
  return { text: `${text}${nl.repeat(pad)}${body}`, write: { table, text: body, pad } }
}

/** 接在末尾一张表。原来已经有这个名字时抛错：写两遍整份就读不通了 */
export function appendTomlTable(text: string, table: string, block: string): { text: string; write: TomlWrite } {
  if (tomlAt(text, table) !== undefined) throw new FileError('shape', table)
  const out = stick(text, table, block)
  // 上级写成了内联表（mcp_servers = { … }）这类接不上去的：写完读不通就不写
  try {
    parseTomlText(out.text)
  } catch {
    throw new FileError('shape', table)
  }
  return out
}

/** 删掉这张表；只剩点号键、内联表这类写法拆不出来的返回 undefined。rest 见 cutSpans */
export function removeTomlTable(text: string, w: TomlWrite, rest: readonly TomlWrite[] = []): string | undefined {
  const spans = ranges(text, w)
  if (!spans.length) return tomlAt(text, w.table) === undefined ? text : undefined
  return cutSpans(text, spans, w, rest)
}

/**
 * 删掉 w 占的这几段和前面补的空行。rest 是面板写的、还留着的别的几处：紧跟在后面的那处接过前面补的空行（改它的 pad），
 * 以后撤到它时照样能和最早的原文对上
 */
export function cutSpans(text: string, spans: readonly Span[], w: TomlWrite, rest: readonly TomlWrite[]): string {
  const last = spans.at(-1)!
  for (const r of spans.length === 1 ? rest : []) {
    const gap = newlineOf(text).repeat(r.pad)
    if (!text.startsWith(gap + onFile(r.text, text), last.to)) continue
    r.pad = w.pad
    return text.slice(0, last.from) + text.slice(last.to + gap.length)
  }
  // 从后往前删，前面的位置不变；补的空行只在最前面那一段前面
  return spans.reduceRight((t, r, i) => cutRange(t, r.from, r.to, i ? 0 : w.pad), text)
}

/** 在原来的位置换成新的内容；拆不出来的返回 undefined */
export function replaceTomlTable(
  text: string,
  w: TomlWrite,
  block: string,
): { text: string; body: string } | undefined {
  const spans = ranges(text, w)
  return spans.length ? swapSpans(text, spans, block) : undefined
}

/** 第一段换成新的内容，其余几段删掉 */
export function swapSpans(text: string, spans: readonly Span[], block: string): { text: string; body: string } {
  const body = withNewline(block, newlineOf(text))
  let out = text
  for (const r of spans.slice(1).reverse()) out = cutRange(out, r.from, r.to, 0)
  return { text: out.slice(0, spans[0].from) + body + out.slice(spans[0].to), body }
}
