/**
 * 管道后面的 grep / Select-String / findstr 是不是只在过滤前一段的输出：没给文件、没让它自己去翻目录就是。
 * 这和「能不能换成等价的 rg」是两回事：以前要换算得出来才放行，`p4 clients | Select-String 'x' -CaseSensitive:$false`
 * 这种参数写法认不全的就被当成搜索退回（用户 2026-12-23 的 cherry-pick 导出），Agent 换几种写法都过不去
 */
import type { Word } from './words.ts'

/** Select-String 里不带值的开关。写成 -CaseSensitive:$false 就是关掉，等于没写 */
const SLS_SWITCHES = [
  'simplematch',
  'casesensitive',
  'list',
  'quiet',
  'allmatches',
  'raw',
  'notmatch',
  'noemphasis',
] as const

/** Select-String 里后面跟一个值的参数（路径类的另列） */
const SLS_VALUES = ['pattern', 'context', 'encoding', 'culture', 'erroraction', 'include', 'exclude', 'inputobject']
const SLS_PATHS = ['path', 'literalpath', 'pspath', 'lp']
const SLS_ALL = new Set<string>([...SLS_SWITCHES, ...SLS_VALUES, ...SLS_PATHS]) // 模块状态：常量，加载后不改

/** 去掉横杠的参数名，不是参数的返回空串 */
const slsName = (w: string | undefined) => /^-([A-Za-z]+)$/.exec(w ?? '')?.[1].toLowerCase() ?? ''

/** Select-String 的一个参数：items 是按引号外的逗号拆开的数组各项 */
export interface SlsArg {
  v: string
  items: string[]
}

/** 去掉前 skip 个字符，再按引号外的逗号拆成数组；引号里的逗号是要搜的内容（`'SetTimer(Handle, this'`） */
function slsArg(w: Word, skip = 0): SlsArg {
  const cuts = [skip - 1, ...(w.commas ?? []).filter((c) => c >= skip), w.v.length]
  return {
    v: w.v.slice(skip),
    items: cuts.slice(1).flatMap((to, i) => w.v.slice(cuts[i]! + 1, to) || []),
  }
}

/**
 * Select-String 的参数整理成「一个参数名、一个值」：
 * - PowerShell 的数组可以在逗号后面带空格（`-Pattern 'a', 'b'`），分词会切成两个，先并回一个
 * - `-参数:值` 拆成两个词；开关的 :$true 只留开关、:$false 整个去掉。跟在带值参数后面的是要搜的词，不拆
 */
export function slsArgs(args: Word[]): SlsArg[] {
  const words: Word[] = []
  for (const w of args) {
    const last = words.at(-1)
    const joined = last && (last.commas?.at(-1) === last.v.length - 1 || w.commas?.[0] === 0)
    if (!joined || /^-[A-Za-z]/.test(w.v)) {
      words.push(w)
      continue
    }
    const commas = [...(last.commas ?? []), ...(w.commas ?? []).map((c) => c + last.v.length)]
    words[words.length - 1] = { v: last.v + w.v, quoted: last.quoted || w.quoted, commas }
  }
  return words.flatMap((w, i) => {
    const m = /^-([A-Za-z]+):([\s\S]*)$/.exec(w.v)
    const name = m?.[1].toLowerCase() ?? ''
    const before = slsName(words[i - 1]?.v)
    if (!m || !SLS_ALL.has(name) || SLS_VALUES.includes(before) || SLS_PATHS.includes(before)) return [slsArg(w)]
    const flag = { v: `-${m[1]}`, items: [] }
    if (!(SLS_SWITCHES as readonly string[]).includes(name)) return [flag, slsArg(w, w.v.length - m[2].length)]
    return /^\$?false$/i.test(m[2]) ? [] : [flag]
  })
}

function slsFilters(args: Word[]): boolean {
  let positional = 0
  let pattern = false
  const a = slsArgs(args).map((x) => x.v)
  for (let i = 0; i < a.length; i++) {
    const name = slsName(a[i])
    if (!name) {
      positional++
      continue
    }
    if (SLS_PATHS.includes(name)) return false
    if (name === 'pattern') pattern = true
    // 不认识的参数当它带一个值：多吞一个词最多是少算一个文件，下面只有刚好多出来的才算给了文件
    if (!(SLS_SWITCHES as readonly string[]).includes(name)) i++
  }
  // 第一个位置参数是要搜的词，第二个才是文件
  return positional <= (pattern ? 0 : 1)
}

/** grep 里后面跟一个值的短选项 */
const GREP_VALUES = 'eABCmfdD'

function grepFilters(args: string[]): boolean {
  let positional = 0
  let pattern = false
  for (let i = 0; i < args.length; i++) {
    const w = args[i]
    const long = /^--([\w-]+)(=)?/.exec(w)
    if (long) {
      if (/^(recursive|dereference-recursive|include|exclude|exclude-dir|directories)$/.test(long[1])) return false
      if (long[1] === 'regexp' || long[1] === 'file') {
        pattern = true
        if (!long[2]) i++
      }
      continue
    }
    if (!/^-[A-Za-z]/.test(w)) {
      // 单独的 - 就是标准输入
      if (w !== '-' && !/^-\d+$/.test(w)) positional++
      continue
    }
    for (let k = 1; k < w.length; k++) {
      if (w[k] === 'r' || w[k] === 'R') return false
      if (!GREP_VALUES.includes(w[k])) continue
      if (w[k] === 'e' || w[k] === 'f') pattern = true
      if (k === w.length - 1) i++
      break
    }
  }
  return positional <= (pattern ? 0 : 1)
}

function findstrFilters(args: string[]): boolean {
  if (args.some((w) => /^\/(s|d:|f:)/i.test(w))) return false
  const pattern = args.some((w) => /^\/[cg]:/i.test(w))
  return args.filter((w) => !w.startsWith('/')).length <= (pattern ? 0 : 1)
}

/** 只读标准输入（head 是 segHead 认出的程序名） */
export function readsPipeOnly(head: string, args: Word[]): boolean {
  const a = args.map((w) => w.v)
  if (head === 'select-string' || head === 'sls') return slsFilters(args)
  if (head === 'findstr') return findstrFilters(a)
  return grepFilters(a)
}
