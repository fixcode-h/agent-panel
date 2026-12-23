/**
 * 把一条命令读成「一句一句」：引号、转义、heredoc、注释、括号和花括号都认，`$( )`、反引号、`( )`、`{ }` 里的命令单独成一组。
 * 一份读法同时照顾 bash、PowerShell、cmd（用户在 Windows 上三种都会碰到）：不是完整的语法分析，只回答「会跑哪几句」。
 * 谁包着谁、真正的程序是哪个在 ./commands.ts；严格的切段（搜索规范、只读判断，认不准就不动）仍在 ./parse.ts 的 splitTop
 */

import { looseParts, stripHeredocs } from './parse.ts'

export interface Word {
  /** 去掉引号后的字，不展开变量；括号、花括号整组算一个词（原样留着） */
  v: string
  /** 第一个带引号的字在 v 里的位置，没有引号为 -1。0 而且 bare 为 false 就是整个词都在引号里 */
  quoteAt: number
  /** 有不在引号里的字 */
  bare: boolean
}

export type Joiner = '' | '&&' | '||' | ';' | '|' | '&' | '\n'

export interface Stmt {
  /** 这一句前面的连接符 */
  op: Joiner
  words: Word[]
  /** 这一句的原文 */
  text: string
  /** 括号、花括号、命令替换里的句子（各成一组） */
  nested: Stmt[][]
  redirects: { op: string; to: string }[]
  /** 喂给它的正文：heredoc、`<<<`。数据还是命令由接它的程序决定 */
  input?: string
}

interface Doc {
  stmt: Stmt
  tag: string
  quoted: boolean
}

const MAX_DEPTH = 40

/** 读到哪了：各个小函数共用 */
interface Cur {
  s: string
  i: number
  /** 双引号里的 `\"` 算转义（bash）；不算时是 PowerShell / cmd 的路径结尾（`"C:\dir\"`） */
  esc: boolean
  /** 引号或括号没配上 */
  bad: boolean
  /** 等着读正文的 heredoc */
  docs: Doc[]
  /** 括号套了几层：太深的当普通的字，免得栈溢出 */
  depth: number
}

/** 正在拼的这一层 */
interface Frame {
  out: Stmt[]
  cur: Stmt
  from: number
  word?: Word
  /** 下一个词归谁：重定向的目标，或 `<<<` 的正文 */
  redir: string
  /** 在几层 case 里：分支的模式（`start)`）不是命令 */
  cases: number
  /** 在 `[[ … ]]` 里：`=~ ^(rm|kill)$` 的括号是正则，不是命令 */
  test: boolean
}

const newStmt = (op: Joiner): Stmt => ({ op, words: [], text: '', nested: [], redirects: [] })
const newCur = (s: string, esc: boolean): Cur => ({ s, i: 0, esc, bad: false, docs: [], depth: 0 })
const newFrame = (from: number): Frame => ({ out: [], cur: newStmt(''), from, redir: '', cases: 0, test: false })

function add(f: Frame, text: string, quoted: boolean) {
  const w = (f.word ??= { v: '', quoteAt: -1, bare: false })
  if (quoted && w.quoteAt < 0) w.quoteAt = w.v.length
  if (!quoted) w.bare = true
  w.v += text
}

function endWord(c: Cur, f: Frame) {
  const w = f.word
  if (!w) return
  f.word = undefined
  if (f.redir === '<<<') f.cur.input = w.v
  else if (f.redir) f.cur.redirects.push({ op: f.redir, to: w.v })
  else f.cur.words.push(w)
  f.redir = ''
  const words = f.cur.words
  if (w.v === 'in' && words.length >= 3 && words[0].v === 'case') {
    f.cases++
    skipPattern(c)
    f.cur.words = []
  }
  if (w.v === 'esac' && words.length === 1 && f.cases) f.cases--
  if (w.bare && /^(\[\[|\]\])$/.test(w.v)) f.test = w.v === '[['
}

function endStmt(c: Cur, f: Frame, op: Joiner) {
  endWord(c, f)
  f.redir = ''
  const st = f.cur
  if (st.words.length || st.nested.length || st.redirects.length) {
    st.text = c.s.slice(f.from, c.i).trim()
    f.out.push(st)
    f.cur = newStmt(op)
  }
  // `a &&` 换行再写 b：中间是空句，照旧算 && 连着的
  else if (/^[\n;]?$/.test(st.op)) st.op = op || st.op
}

/** case 分支的模式：`start|run)` 整段跳过，后面才是命令 */
function skipPattern(c: Cur) {
  const m = /^\s*(?!esac\b)\(?[^()]*\)/.exec(c.s.slice(c.i))
  if (m) c.i += m[0].length
}

/**
 * 嵌着的一组：开头的 lead（`$(`、`{`……）还没读；整组原文算进当前的词，免得里面的空格把词切开。
 * data：里面是几个字，不是命令；字里的 `$( )` 照样会执行
 */
function group(c: Cur, f: Frame, end: ')' | '}', lead: string, o: { quoted?: boolean; data?: boolean } = {}) {
  const from = c.i
  c.i += lead.length
  if (c.depth < MAX_DEPTH) {
    c.depth++
    const body = list(c, end)
    c.depth--
    if (o.data) f.cur.nested.push(...body.flatMap((x) => x.nested))
    else if (body.length) f.cur.nested.push(body)
  }
  add(f, c.s.slice(from, c.i), !!o.quoted)
}

/** `$…`：命令替换读成嵌着的一组；`${…}`、`$(( ))` 只是取值，原样留着 */
function dollar(c: Cur, f: Frame, quoted: boolean) {
  const { s, i } = c
  if (s[i + 1] === '(' && s[i + 2] === '(') {
    const end = s.indexOf('))', i)
    const text = end < 0 ? '' : s.slice(i, end + 2)
    if (text && !text.includes('\n')) {
      add(f, text, quoted)
      c.i = end + 2
      return
    }
  }
  if (s[i + 1] === '(') return group(c, f, ')', '$(', { quoted })
  if (s[i + 1] === '{') {
    const end = s.indexOf('}', i)
    if (end > 0) {
      const text = s.slice(i, end + 1)
      if (/\$\(|`/.test(text)) f.cur.nested.push(list(newCur(text.slice(2, -1), c.esc), ''))
      add(f, text, quoted)
      c.i = end + 1
      return
    }
  }
  // bash 的 $'…'：里面的 \' 是转义
  if (!quoted && s[i + 1] === "'") {
    const m = /^\$'((?:[^'\\]|\\[\s\S])*)'/.exec(s.slice(i))
    if (m) {
      add(f, m[1], true)
      c.i += m[0].length
      return
    }
  }
  add(f, '$', quoted)
  c.i++
}

/** 反引号：bash 里是命令替换；配不上对的是 PowerShell 的转义，去掉它、留下后面的字 */
function backtick(c: Cur, f: Frame, quoted: boolean) {
  // 只在这一行、双引号里只在这对引号里找另一半：PowerShell 的 "a`tb" 隔几行也会有下一个反引号
  const m = (quoted ? /^`([^`"\n]*)`/ : /^`([^`\n]*)`/).exec(c.s.slice(c.i))
  if (!m) {
    add(f, c.s[c.i + 1] ?? '', quoted)
    c.i += 2
    return
  }
  const inner = list(newCur(m[1], c.esc), '')
  if (inner.length) f.cur.nested.push(inner)
  add(f, m[0], quoted)
  c.i += m[0].length
}

/** 会展开的一段字：双引号里（end 是 `"`），或不带引号的 heredoc 正文（end 为空，读到结尾） */
function expandable(c: Cur, f: Frame, end: '"' | '') {
  while (c.i < c.s.length) {
    const ch = c.s[c.i]
    if (ch === end) {
      c.i++
      return
    }
    if (ch === '\\') {
      const next = c.s[c.i + 1] ?? ''
      if ((c.esc || next !== '"') && /["\\$`]/.test(next)) {
        add(f, next, true)
        c.i += 2
      } else {
        add(f, ch, true)
        c.i++
      }
    } else if (ch === '`') backtick(c, f, true)
    else if (ch === '$') dollar(c, f, true)
    else {
      add(f, ch, true)
      c.i++
    }
  }
  if (end) c.bad = true
}

function quoted(c: Cur, f: Frame) {
  const q = c.s[c.i]
  add(f, '', true)
  c.i++
  if (q === '"') return expandable(c, f, '"')
  const end = c.s.indexOf("'", c.i)
  add(f, c.s.slice(c.i, end < 0 ? undefined : end), true)
  if (end < 0) c.bad = true
  c.i = end < 0 ? c.s.length : end + 1
}

/** PowerShell 的 here-string（`@'` 换行 … 换行 `'@`）：正文是一个字符串 */
function hereString(c: Cur, f: Frame): boolean {
  const m = /^@(['"])[ \t]*\r?\n([\s\S]*?)\r?\n\1@/.exec(c.s.slice(c.i))
  if (!m) return false
  add(f, '', true)
  if (m[1] === '"') {
    const inner = newCur(m[2], c.esc)
    const g = newFrame(0)
    expandable(inner, g, '')
    f.cur.nested.push(...g.cur.nested)
  }
  add(f, m[2], true)
  c.i += m[0].length
  return true
}

/**
 * 反斜杠：bash 的转义和 Windows 的路径分隔用同一个字符，按后面跟的字分——
 * 空白和分隔符按转义（`foo\ bar`、`grep a\|b`、find 的 `\;`），像路径结尾的（`cd G:\x\; …`）不算；其余原样留着
 */
function backslash(c: Cur, f: Frame) {
  const { s } = c
  const next = s[c.i + 1] ?? ''
  const v = f.word?.v ?? ''
  if (next === '\n' || (next === '\r' && s[c.i + 2] === '\n')) {
    // 前面是空白的才是续行；紧跟在路径后面的（PowerShell 的 `cd G:\x\`）是路径的一部分，换行照常断句
    if (f.word) add(f, '\\', false)
    c.i += f.word ? 1 : next === '\r' ? 3 : 2
    return
  }
  if (next === ' ') {
    const rest = s.slice(c.i + 2).trimStart()
    const pathEnd = /[\\:]/.test(v) || /^\.{0,2}$/.test(v) || !rest || /^[-/&|;)}<>]/.test(rest)
    add(f, pathEnd ? '\\' : ' ', false)
    c.i += pathEnd ? 1 : 2
    return
  }
  if (/[;|&]/.test(next)) {
    const pathEnd = !!v && !/[}+]$/.test(v) && /^(\s|$)/.test(s.slice(c.i + 2, c.i + 3))
    add(f, pathEnd ? '\\' : next, false)
    c.i += pathEnd ? 1 : 2
    return
  }
  add(f, /["'`$]/.test(next) ? next : `\\${next}`, false)
  c.i += 2
}

/** 重定向、heredoc、进程替换、PowerShell 的块注释；都不是时当普通的字 */
function angle(c: Cur, f: Frame) {
  const rest = c.s.slice(c.i)
  if (rest.startsWith('<#')) {
    const end = rest.indexOf('#>')
    c.i += end < 0 ? rest.length : end + 2
    return
  }
  const doc = /^<<-?[ \t]*(?:(['"])([^'"\n]+)\1|(\\?)([A-Za-z_][\w-]*))/.exec(rest)
  if (doc) {
    endWord(c, f)
    c.docs.push({ stmt: f.cur, tag: doc[2] ?? doc[4], quoted: !!(doc[1] || doc[3]) })
    c.i += doc[0].length
    return
  }
  const op = /^(?:<<<|<>|<&|<|>>|>\||>&|>)/.exec(rest)![0]
  // 前面紧跟的数字、`*` 是文件描述符（`2>`、PowerShell 的 `*>`），不是参数
  if (f.word?.bare && /^(?:\d|\*)$/.test(f.word.v)) f.word = undefined
  if ((op === '<' || op === '>') && rest[1] === '(') return group(c, f, ')', `${op}(`)
  endWord(c, f)
  c.i += op.length
  const fd = op.endsWith('&') && /^(?:\d|-)/.exec(rest.slice(op.length))
  if (fd) c.i += fd[0].length
  else f.redir = op
}

/** 换行之后读等着的 heredoc 正文；不带引号的正文里 `$( )`、反引号真的会执行 */
function readDocs(c: Cur) {
  for (const d of c.docs.splice(0)) {
    const lines: string[] = []
    while (c.i < c.s.length) {
      const nl = c.s.indexOf('\n', c.i)
      const line = c.s.slice(c.i, nl < 0 ? undefined : nl)
      c.i = nl < 0 ? c.s.length : nl + 1
      if (line.trim() === d.tag) break
      lines.push(line)
    }
    d.stmt.input = lines.join('\n')
    if (d.quoted || !/\$\(|`/.test(d.stmt.input)) continue
    const f = newFrame(0)
    expandable(newCur(d.stmt.input, true), f, '')
    d.stmt.nested.push(...f.cur.nested)
  }
}

/** 读到 end（没有 end 就读到结尾）为止的一串句子 */
function list(c: Cur, end: '' | ')' | '}'): Stmt[] {
  const f = newFrame(c.i)
  while (c.i < c.s.length) {
    const ch = c.s[c.i]
    const next = c.s[c.i + 1]
    if (end && ch === end) {
      endStmt(c, f, '')
      c.i++
      return f.out
    }
    if (ch === '\n') {
      endStmt(c, f, '\n')
      c.i++
      readDocs(c)
      f.from = c.i
    } else if (/\s/.test(ch)) {
      endWord(c, f)
      c.i++
    } else if (ch === '#' && !f.word) {
      const nl = c.s.indexOf('\n', c.i)
      c.i = nl < 0 ? c.s.length : nl
    } else if (ch === '@' && !f.word && hereString(c, f)) continue
    else if (ch === "'" || ch === '"') quoted(c, f)
    else if (ch === '\\') backslash(c, f)
    // 行尾的反引号（PowerShell）、^（cmd）是续行
    else if ((ch === '`' || (ch === '^' && !f.word)) && /^\r?\n/.test(c.s.slice(c.i + 1, c.i + 3)))
      c.i += next === '\r' ? 3 : 2
    else if (ch === '`') backtick(c, f, false)
    else if (ch === '$') dollar(c, f, false)
    // bash 的数组 `files=(a b)`、`[[ ]]` 里的正则：里面是几个字，不是命令
    else if (ch === '(') group(c, f, ')', '(', { data: f.test || /^[A-Za-z_]\w*\+?=$/.test(f.word?.v ?? '') })
    else if (ch === '{' && next !== '}') group(c, f, '}', '{')
    else if (ch === '<' || ch === '>') angle(c, f)
    else if (ch === '&' && next === '>') {
      endWord(c, f)
      c.i++
    } else if (ch === '&' || ch === '|' || ch === ';' || ch === ')') {
      const two = (ch === '&' || ch === '|') && next === ch
      const op = two ? (`${ch}${ch}` as Joiner) : ch === ')' ? ';' : ch
      endStmt(c, f, op)
      c.i += two || (ch === '|' && next === '&') || (ch === ';' && next === ';') ? 2 : 1
      f.from = c.i
      if (ch === ';' && next === ';' && f.cases) skipPattern(c)
    } else {
      // `{}`（find、xargs 的占位）和其余的字
      add(f, ch === '{' ? '{}' : ch, false)
      c.i += ch === '{' ? 2 : 1
    }
  }
  endStmt(c, f, '')
  if (end) c.bad = true
  return f.out
}

/**
 * 读成一句一句。引号、括号配不上时依次退让：双引号里的 `\"` 改按路径结尾算；还不行就按连接符硬切成几段各读各的，
 * 宁可多看几段（`echo don't && rd /s /q x` 在 cmd 里撇号不是引号）
 */
export function statements(text: string): Stmt[] {
  for (const esc of [true, false]) {
    const c = newCur(text, esc)
    const out = list(c, '')
    if (!c.bad) return out
  }
  return looseParts(stripHeredocs(text)).flatMap((x) => list(newCur(x, true), ''))
}
