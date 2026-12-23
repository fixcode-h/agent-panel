/**
 * 不合规范的搜索命令 → 按规范该怎么写的 rg（搜索规范，用户 2026-11-27 定：不合规范的直接退回并告诉怎么写）。
 * 一个程序一个换算函数，登记在 CONVERTERS 里；认不全的参数不硬换，交回一句「该用什么」的说明，
 * 由 Agent 自己按规范重写（宁可让它自己写，也不给出语义不对的命令）
 */
import { slsArgs } from './filter-args.ts'
import { quoteArg, type Word } from './words.ts'

/** 拼一条 rg 用的零件 */
export interface RgPlan {
  /** 按内容找（rg -n）还是按名字列文件（rg --files） */
  files: boolean
  flags: string[]
  patterns: string[]
  paths: string[]
  /** -g / --iglob 的值（排除的写成 !x） */
  globs: string[]
  /** 不分大小写匹配文件名（Windows 的 Get-ChildItem、find -iname） */
  iglob?: boolean
  /** 原命令不带行号（grep 没写 -n）：不加 -n，后面接着 sort | uniq -c、cut 时每行多个行号就全错了 */
  plain?: boolean
  /** 换算出来的范围和原来不一样（目录名里带通配、rg 不支持的正则）：只用来检查规范，不拿出来当改法（./copyable.ts） */
  unsure?: boolean
}

/** 换不了时：直接给 Agent 看的一句「改用什么」 */
export interface NoPlan {
  hint: string
}

export type Converted = RgPlan | NoPlan

export const isPlan = (c: Converted): c is RgPlan => 'files' in c

export function renderRg(p: RgPlan): string {
  const parts = ['rg', ...(p.files ? ['--files'] : p.plain ? [] : ['-n']), ...p.flags]
  if (!p.files) {
    // - 开头的词（->Foo）不写 -e 会被当成参数
    if (p.patterns.length === 1 && !p.patterns[0].startsWith('-')) parts.push(quoteArg(p.patterns[0]))
    else for (const x of p.patterns) parts.push('-e', quoteArg(x))
  }
  parts.push(...p.paths.map(quoteArg))
  for (const g of p.globs) parts.push(p.iglob && !g.startsWith('!') ? '--iglob' : '-g', quoteArg(g))
  return parts.join(' ')
}

/**
 * grep 的基本正则（不加 -E）里 \| \( \) \{ \} \+ \? 才是元字符、不带反斜杠的是普通字符；rg 正好反过来。
 * 照字面换一遍，模型照着 grep 习惯写的「A\|B」在 rg 里才是「或」。
 * 中间的 $、^ 在 grep 里也是普通字符，在 rg 里是行尾、行首：`'$name'` 不转义就一条都搜不到；
 * 开头的 * 也是普通字符，在 rg 里是语法错误
 */
export function breToRg(p: string): string {
  let out = ''
  for (let i = 0; i < p.length; i++) {
    const c = p[i]
    const cls = c === '[' ? /^\[\^?\]?[^\]]*\]/.exec(p.slice(i))?.[0] : undefined
    if (cls) {
      // [ ] 里的符号本来就是普通字符，整段照抄
      out += cls
      i += cls.length - 1
    } else if (c === '\\' && i + 1 < p.length) {
      const n = p[i + 1]
      out += '|(){}+?'.includes(n) ? n : c + n
      i++
    }
    // 字面的 | 写成 [|]：写成 \| 会被「rg 里 \| 不是或」那条再退回一次
    else if (c === '|') out += '[|]'
    else if (c === '$' && !/^(?:$|\\[|)])/.test(p.slice(i + 1))) out += '\\$'
    else if (c === '^' && !/(?:^|\\[|(])$/.test(p.slice(0, i))) out += '\\^'
    else if (c === '*' && /(?:^|\\[|(])\^?$/.test(p.slice(0, i))) out += '\\*'
    else out += '(){}+?'.includes(c) ? `\\${c}` : c
  }
  return out
}

/**
 * grep、PowerShell 认而 rg（Rust 正则）会报语法错误的写法：不是重复次数的 {（`struct Foo {`）、[ ] 里的 [，转义掉。
 * 反向引用（\1）、前后断言、开头的 * 换不了，返回空
 */
export function toRustRegex(p: string): string | undefined {
  let out = ''
  for (let i = 0; i < p.length; i++) {
    const c = p[i]
    const cls = c === '[' ? /^\[\^?\]?(?:\[:\w+:\]|[^\]])*\]/.exec(p.slice(i))?.[0] : undefined
    if (cls) {
      out += c + cls.slice(1).replace(/\\.|\[(?!:\w+:\])/g, (x) => (x === '[' ? '\\[' : x))
      i += cls.length - 1
    } else if (c === '\\') {
      if (/[1-9]/.test(p[i + 1] ?? '')) return undefined
      out += c + (p[++i] ?? '')
    } else if ((c === '(' && /^\?<?[=!]/.test(p.slice(i + 1))) || (c === '*' && !i)) return undefined
    else out += c === '{' && !/^\{\d+(?:,\d*)?\}/.test(p.slice(i)) ? '\\{' : c
  }
  return out
}

/** 把换好的正则放回去；有一个换不了就不拿这条命令当改法 */
function rustPatterns(plan: RgPlan, from: (p: string) => string = (p) => p) {
  plan.patterns = plan.patterns.map((p) => {
    const x = toRustRegex(from(p))
    if (x === undefined) plan.unsure = true
    return x ?? p
  })
}

/** 没加引号时写成 \*.ts：反斜杠是给 shell 看的，带进 -g 就成了找字面的 *，一个都匹配不上 */
const globOf = (v: string) => v.replace(/\\([*?[\]{}])/g, '$1')

/** 带通配的路径拆成「目录 + 文件名通配」：Source\*.h → Source、*.h */
function splitGlobPath(p: string): { dir: string; glob: string } | undefined {
  const norm = p.replace(/\\/g, '/')
  if (!/[*?]/.test(norm)) return undefined
  const at = norm.lastIndexOf('/')
  const dir = at < 0 ? '' : norm.slice(0, at)
  if (/[*?]/.test(dir))
    return { dir: dir.split(/\/[^/]*[*?]/)[0] || '.', glob: norm.slice(dir.split(/\/[^/]*[*?]/)[0].length + 1) }
  return { dir: dir || '.', glob: norm.slice(at + 1) }
}

function addPath(plan: RgPlan, p: string) {
  const g = splitGlobPath(p)
  if (!g) return plan.paths.push(p)
  // src/*/x.lua 换成 -g '*/x.lua' 时 rg 按工作目录比，搜到的不是那几个文件
  if (g.glob.includes('/')) plan.unsure = true
  if (g.dir !== '.' || plan.paths.length) plan.paths.push(g.dir)
  plan.globs.push(g.glob)
}

/**
 * 路径里的通配（src/*.ts）是 shell 在那一层目录里展开的，不往下找；rg 的 -g 每一层都比，不限层数的话
 * `grep foo *.txt` 照抄改法会把整个项目扫一遍。递归的只有全是「*.扩展名」（展开出来都是文件）时才限
 */
function limitDepth(plan: RgPlan, paths: string[], recursive: boolean) {
  const wild = paths.filter((p) => /[*?]/.test(p))
  if (wild.length && (!recursive || (wild.length === paths.length && wild.every((p) => /\.\w+$/.test(p)))))
    plan.flags.push('--max-depth', '1')
}

const vals = (w: Word[]) => w.map((x) => x.v)

/** grep / egrep / fgrep：-r 去掉（rg 默认递归），--include 换成 -g，基本正则换成 rg 的写法 */
function grepToRg(args: Word[], head: string): Converted {
  const plan: RgPlan = { files: false, flags: [], patterns: [], paths: [], globs: [] }
  let mode = head === 'egrep' ? 'E' : head === 'fgrep' ? 'F' : 'G'
  let numbered = false
  let recursive = false
  const rest: string[] = []
  const a = vals(args)
  for (let i = 0; i < a.length; i++) {
    const w = a[i]
    if (w === '--') {
      rest.push(...a.slice(i + 1))
      break
    }
    // grep -3 是前后各带 3 行
    if (/^-\d+$/.test(w)) {
      plan.flags.push('-C', w.slice(1))
      continue
    }
    const long = /^--([\w-]+)(?:=(.*))?$/.exec(w)
    if (long) {
      const [, name, inline] = long
      const val = () => inline ?? a[++i] ?? ''
      if (name === 'line-number') numbered = true
      else if (name === 'include') plan.globs.push(globOf(val()))
      else if (name === 'exclude') plan.globs.push(`!${globOf(val())}`)
      else if (name === 'exclude-dir') plan.globs.push(`!${globOf(val())}/`)
      else if (name === 'regexp') plan.patterns.push(val())
      else if (['ignore-case', 'word-regexp', 'files-with-matches', 'count', 'invert-match'].includes(name))
        plan.flags.push(`--${name}`)
      else if (['recursive', 'dereference-recursive'].includes(name)) recursive = true
      else if (['no-messages', 'color', 'binary-files'].includes(name)) {
        if (name === 'binary-files' && inline === undefined) i++
      } else if (name === 'extended-regexp') mode = 'E'
      else if (name === 'fixed-strings') mode = 'F'
      else return { hint: `grep 的 --${name} 换不成 rg，按搜索规范自己写 rg` }
      continue
    }
    if (/^-[A-Za-z]+/.test(w) && w !== '-') {
      const letters = w.slice(1)
      for (let k = 0; k < letters.length; k++) {
        const f = letters[k]
        const tail = letters.slice(k + 1)
        if ('eABCm'.includes(f)) {
          const v = tail || a[++i] || ''
          if (f === 'e') plan.patterns.push(v)
          else plan.flags.push(`-${f}`, v)
          break
        }
        if (f === 'n') numbered = true
        else if (f === 'r' || f === 'R') recursive = true
        if ('rRnsHI'.includes(f)) continue
        if (f === 'E' || f === 'F' || f === 'G') mode = f
        else if ('iwlcvo'.includes(f)) plan.flags.push(`-${f}`)
        // 不写文件名：rg 里是 -I（-h 是帮助）
        else if (f === 'h') plan.flags.push('-I')
        else if (f === 'P') return { hint: 'grep -P 的正则改用 rg 写（rg 默认就是 Perl 风格的正则，复杂的加 -P）' }
        else return { hint: `grep 的 -${f} 换不成 rg，按搜索规范自己写 rg` }
      }
      continue
    }
    rest.push(w)
  }
  if (!plan.patterns.length) {
    const p = rest.shift()
    if (p === undefined) return { hint: '没认出要搜的词：写成 rg -n "词" <模块目录>' }
    plan.patterns.push(p)
  }
  if (mode === 'F') plan.flags.unshift('-F')
  else rustPatterns(plan, mode === 'G' ? breToRg : undefined)
  plan.plain = !numbered
  limitDepth(plan, rest, recursive)
  for (const p of rest) addPath(plan, p)
  return plan
}

/** find：起点 + -name / -iname / -maxdepth / -not -path；按时间、大小、-exec 这些换不了 */
function findToRg(args: Word[]): Converted {
  const plan: RgPlan = { files: true, flags: [], patterns: [], paths: [], globs: [] }
  const a = vals(args)
  let i = 0
  while (i < a.length && !/^(?:[-!(]|\\\()/.test(a[i])) plan.paths.push(a[i++])
  let not = false
  let filesOnly = false
  let or = false
  for (; i < a.length; i++) {
    const w = a[i]
    if (w === '!' || w === '-not') not = true
    else if (w === '-name' || w === '-iname') {
      const v = globOf(a[++i] ?? '*')
      plan.globs.push(not ? `!${v}` : v)
      not = false
      if (w === '-iname') plan.iglob = true
    } else if (w === '-path' || w === '-ipath' || w === '-wholename') {
      const v = globOf(a[++i] ?? '')
      if (!not) return { hint: "find -path 改用 rg --files <目录> -g '<路径通配>'" }
      // find 的 * 跨目录，rg 的 -g 里 * 只管一层：两头的 */、/* 换成 **，不然只排除得掉固定深度的那一层
      plan.globs.push(`!${v.replace(/^\.\//, '').replace(/^\*\//, '**/').replace(/\/\*$/, '/**')}`)
      not = false
    } else if (w === '-maxdepth') plan.flags.push('--max-depth', a[++i] ?? '1')
    else if (w === '-type') {
      const v = a[++i]
      if (v === 'd')
        return { hint: "找目录：用 ls <父目录> 看一层，或 rg --files <目录> -g '*名字*' 从文件路径里看目录" }
      if (v === 'f') filesOnly = true
    } else if (w === '-print0') plan.flags.push('-0')
    else if (w === '-o' || w === '-or') or = true
    else if (['-print', '(', ')', '\\(', '\\)', '-a', '-and', '-prune'].includes(w)) continue
    else if (/^-(newer|mtime|mmin|ctime|cmin|atime|newermt)/.test(w))
      return { hint: '找最近改过的文件用版本管理（git status、p4 opened、p4 diff -se），不要按修改时间扫目录树' }
    else if (w === '-exec' || w === '-execdir' || w === '-delete')
      return { hint: "find -exec 拆开：先 rg --files <目录> -g '<名字>' 找到文件，再对找到的文件单独操作" }
    else return { hint: `find 的 ${w} 换不成 rg，按搜索规范用 rg --files <目录> -g '<名字>'` }
  }
  const named = plan.globs.filter((g) => !g.startsWith('!'))
  // 没写 -type f、名字又没有扩展名（find . -name Weapons）：多半在找目录，rg --files 只列文件，会显得像没有
  if (!filesOnly && named.some((g) => !/[.*?[]/.test(g)))
    return { hint: "找文件写成 rg --files <目录> -g '名字'；找的是目录就用 ls <父目录> 看一层" }
  // 几个 -name 之间没有 -o 是「都要满足」，rg 的几个 -g 是「满足一个就行」
  if (named.length > 1 && !or) plan.unsure = true
  // 排除的放后面：rg 的 -g 后写的算数，排除写在前面会被后面的 *.ts 又放回来
  plan.globs = [...named, ...plan.globs.filter((g) => g.startsWith('!'))]
  if (!plan.paths.length) plan.paths.push('.')
  if (plan.paths.length === 1 && plan.paths[0] === '.') plan.paths = []
  return plan
}

/** Get-ChildItem / gci / ls -R / dir /s：按名字列文件 */
function listToRg(args: Word[]): Converted {
  const plan: RgPlan = { files: true, flags: [], patterns: [], paths: [], globs: [], iglob: true }
  const a = vals(args)
  for (let i = 0; i < a.length; i++) {
    const w = a[i]
    const low = w.toLowerCase()
    if (/^-(path|literalpath)$/.test(low)) addPath(plan, a[++i] ?? '.')
    else if (/^-(filter|include)$/.test(low)) plan.globs.push(...(a[++i] ?? '*').split(',').map((x) => x.trim()))
    else if (low === '-exclude') plan.globs.push(...(a[++i] ?? '').split(',').map((x) => `!${x.trim()}`))
    else if (low === '-depth') plan.flags.push('--max-depth', String(Number(a[++i] ?? 0) + 1))
    else if (low === '-directory' || low === '-ad' || low === '/ad')
      return { hint: "找目录：用 ls <父目录> 看一层，或 rg --files <目录> -g '*名字*' 从文件路径里看目录" }
    else if (/^-erroraction$/.test(low)) i++
    else if (/^(-recurse|-file|-force|-name|-r|\/s|\/b|\/a-d|-af)$/.test(low) || /^-[a-z]*r[a-z]*$/i.test(w)) continue
    else if (/^[-/]/.test(w)) return { hint: `${w} 换不成 rg，按搜索规范用 rg --files <目录> -g '<名字>'` }
    else addPath(plan, w)
  }
  return plan
}

/** Select-String -Path / sls：默认不分大小写，-SimpleMatch 是按原文 */
function slsToRg(args: Word[]): Converted {
  const plan: RgPlan = { files: false, flags: ['-i'], patterns: [], paths: [], globs: [] }
  const words = slsArgs(args)
  const a = words.map((x) => x.v)
  const pos: string[][] = []
  const paths: string[] = []
  for (let i = 0; i < a.length; i++) {
    const low = a[i].toLowerCase()
    if (low === '-pattern') plan.patterns.push(...(words[++i]?.items ?? []))
    else if (low === '-path' || low === '-literalpath') paths.push(...(words[++i]?.items ?? []))
    else if (low === '-simplematch') plan.flags.push('-F')
    else if (low === '-casesensitive') plan.flags = plan.flags.filter((f) => f !== '-i')
    // -Quiet 会打印 True；rg -q 什么都不打印，照抄了会被当成没找到，所以换成列文件名
    else if (low === '-list' || low === '-quiet') plan.flags.push('-l')
    else if (low === '-notmatch') plan.flags.push('--invert-match')
    else if (['-allmatches', '-raw', '-noemphasis'].includes(low)) continue
    else if (low === '-context') {
      const [b, f] = (a[++i] ?? '0').split(',')
      plan.flags.push('-B', b, '-A', f ?? b)
    } else if (low === '-include') plan.globs.push(...(a[++i] ?? '').split(','))
    else if (low === '-erroraction') i++
    else if (/^-/.test(low)) return { hint: `Select-String 的 ${a[i]} 换不成 rg，按搜索规范自己写 rg` }
    else pos.push(words[i]!.items)
  }
  if (!plan.patterns.length) plan.patterns.push(...(pos.shift() ?? []))
  if (!plan.flags.includes('-F')) rustPatterns(plan)
  paths.push(...pos.flat())
  limitDepth(plan, paths, false)
  for (const p of paths) addPath(plan, p)
  if (!plan.patterns.length) return { hint: '写成 rg -n "词" <模块目录> -g \'*.扩展名\'' }
  return plan
}

/** findstr：空格分开的几个词是「或」，/c:"x" 是整句按原文；/r 才是正则 */
function findstrToRg(args: Word[]): Converted {
  const plan: RgPlan = { files: false, flags: [], patterns: [], paths: [], globs: [] }
  let regex = false
  let recursive = false
  const pos: string[] = []
  for (const w of vals(args)) {
    const low = w.toLowerCase()
    const c = /^\/c:(.*)$/i.exec(w)
    if (c) plan.patterns.push(c[1])
    else if (low === '/i') plan.flags.push('-i')
    else if (low === '/r') regex = true
    else if (low === '/m') plan.flags.push('-l')
    else if (low === '/x') plan.flags.push('-x')
    else if (low === '/s') recursive = true
    else if (/^\/[npl]$/.test(low)) continue
    else if (/^\//.test(w)) return { hint: `findstr 的 ${w} 换不成 rg，按搜索规范自己写 rg` }
    else pos.push(w)
  }
  if (!plan.patterns.length) plan.patterns.push(...(pos.shift() ?? '').split(/\s+/).filter(Boolean))
  if (!regex) plan.flags.unshift('-F')
  // findstr 的正则里 ( ) { } + ? | 都是普通字符，在 rg 里不是
  else if (plan.patterns.some((p) => /[(){}+?|]/.test(p))) plan.unsure = true
  if (!recursive) limitDepth(plan, pos, false)
  for (const p of pos) addPath(plan, p)
  return plan
}

/** git grep：参数和 grep 差不多，路径写在 -- 后面；-- 前面多出来的是版本（HEAD~1、提交号），rg 搜不了历史 */
function gitGrepToRg(args: Word[]): Converted {
  const at = args.findIndex((w) => w.v === '--')
  const plan = grepToRg(at < 0 ? args : args.slice(0, at), 'grep')
  if (!isPlan(plan)) return plan
  if (at >= 0 ? plan.paths.length : plan.paths.some((p) => /^HEAD\b|[~^]\d*$|^[0-9a-f]{7,40}$/.test(p)))
    return {
      hint: 'git grep 指定了版本：rg 只搜工作区里的文件；看某个版本用 git show <版本>:<文件>，找改动用 git log -S',
    }
  const specs = vals(at < 0 ? [] : args.slice(at + 1))
  if ([...specs, ...plan.paths].some((p) => p.startsWith(':')))
    return { hint: "git grep 的 :!、:(…) 路径写法换不成 rg：不搜的目录写成 -g '!目录/'，只搜的写成起点" }
  for (const p of specs) addPath(plan, p)
  return plan
}

/** fd / ag / ack / tree 的选项各不相同，不逐个认：带了选项就只说怎么写，不然选项的值会被当成要搜的词、起点 */
const flagged = (args: Word[]) => args.some((w) => !w.quoted && /^[-/][A-Za-z-]/.test(w.v) && !/^\/.*\//.test(w.v))
function fdToRg(args: Word[]): Converted {
  const a = vals(args)
  // fd 的词是正则，-g 是通配：带元字符的换不了
  if (flagged(args) || /[\\.*+?^$()[\]{}|]/.test(a[0] ?? ''))
    return { hint: "按名字找文件写成 rg --files <目录> -g '*名字*'，按扩展名写成 -g '*.扩展名'" }
  return { files: true, flags: [], patterns: [], paths: a.slice(1), globs: a[0] ? [`*${a[0]}*`] : [], iglob: true }
}
function agToRg(args: Word[]): Converted {
  const a = vals(args)
  if (!a.length || flagged(args)) return { hint: '写成 rg -n "词" <模块目录> -g \'*.扩展名\'' }
  return { files: false, flags: [], patterns: [a[0]], paths: a.slice(1), globs: [] }
}
function treeToRg(args: Word[]): Converted {
  if (flagged(args)) return { hint: '看一层用 ls <目录>，列整棵用 rg --files <目录>，限层数加 --max-depth' }
  return { files: true, flags: [], patterns: [], paths: vals(args), globs: [] }
}

/** 程序名（segHead 的结果）→ 换算函数；git grep 由调用方按子命令认 */
export const CONVERTERS: Record<string, (args: Word[], head: string) => Converted> = {
  grep: grepToRg,
  egrep: grepToRg,
  fgrep: grepToRg,
  ugrep: grepToRg,
  find: findToRg,
  'get-childitem': listToRg,
  gci: listToRg,
  ls: listToRg,
  dir: listToRg,
  'select-string': slsToRg,
  sls: slsToRg,
  findstr: findstrToRg,
  'git-grep': gitGrepToRg,
  fd: fdToRg,
  ag: agToRg,
  ack: agToRg,
  tree: treeToRg,
}
