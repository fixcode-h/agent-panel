/**
 * 退回说明里能不能给「改成：……」：给出来的命令 Agent 多半照抄，所以必须照抄就能跑、搜的还是原来那些东西。
 * 有变量、命令替换、PowerShell 管道、引号和通配认不准的，换算出来的命令常常跑不通——`"$f"` 被改成 `'$f'` 就成了找字面的 $f，
 * `Get-ChildItem … | Select-Object FullName` 换成 rg 后管道后面取不到属性（2026-12-23 核对导出，49 条退回里至少 5 条照改会坏）。
 * 这些只说规则和写法示例，让 Agent 自己改。宁可少给，不给错的
 */
import type { SegCheck } from './rules.ts'
import { isPlan } from './to-rg.ts'

/** 不给改法时告诉 Agent 的原因（提示词，不翻译） */
const WHY = {
  unparsed: '整条命令里有命令替换、heredoc 或没配对的引号，面板切不准',
  variable: '里面有变量或命令替换（自己改时变量照旧放在双引号里，单引号里不展开）',
  objects: 'PowerShell 的搜索结果后面接着管道：后面要的是对象，rg 给的是一行行文字，管道后面的也要跟着改',
  redirect: '结果重定向到了文件，换算时会丢',
  foreign: "里面有 grep 才有的参数，rg 不认（只搜、不搜哪些文件写成 -g '*.扩展名'、-g '!目录/'，-R、--recursive 去掉）",
  shape: '引号、括号、通配或正则的写法面板认不准',
} as const
export type NoCopy = keyof typeof WHY
export const noCopyText = (k: NoCopy) => WHY[k]

/** 输出是对象、不是文字的搜索命令：后面接了管道就不能只换前面这一段 */
const OBJECTS = new Set(['get-childitem', 'gci', 'select-string', 'sls']) // 模块状态：常量，加载后不改

/** 照 grep 习惯加在 rg 上的参数：只去掉别的问题，照抄还是报「认不出的参数」 */
const GREP_ONLY =
  /^(?:--(?:include|exclude|exclude-dir|exclude-from|recursive|dereference-recursive|extended-regexp|basic-regexp|perl-regexp)(?:=|$)|-R$)/

/** 吞报错、2>&1 和 PowerShell 的常量不算变量、重定向：吞报错由 hide-errors 规则处理，其余换算时去掉也不影响结果 */
const HARMLESS = /\d?>&\d|\b2>\s*(?:\/dev\/null|\$null|nul)\b|\$(?:true|false|null)\b/gi

/**
 * 按引号逐字看一段命令，碰到换算会出错的写法就说是哪一种。
 * rg 是在原文上删改（inPlace），括号、重定向、~ 都还在原处，只看变量和引号；别的程序整段重写，都要看
 */
function scan(seg: string, o: { inPlace: boolean; isFind: boolean }): NoCopy | undefined {
  const s = seg.replace(HARMLESS, '')
  let q = ''
  for (let i = 0; i < s.length; i++) {
    const c = s[i]
    const next = s[i + 1] ?? ''
    if (q === "'") {
      if (c === q) q = ''
      continue
    }
    // 双引号里、引号外都会展开的
    if (c === '`' || (c === '$' && /[\w{(@*#?$!:-]/.test(next)) || /^%\w+%/.test(s.slice(i, i + 64))) return 'variable'
    if (c === '\\') {
      // 引号外的 \" \| \$ 这些：换算时反斜杠去留认不准（PowerShell 的 "src\" 里它也不是转义，多出来的引号会落到这里）
      if (!q && /["'\s$|&;<>#]/.test(next)) return 'shape'
      // find 的 \( \) 换算时认得；别的程序后面跟着转义的括号是没加引号的正则，bash 会先吃掉反斜杠
      if (!q && !o.inPlace && !o.isFind && /[()]/.test(next)) return 'shape'
      i++
      continue
    }
    if (q) {
      if (c === q) q = ''
      continue
    }
    if (c === '"' || c === "'") q = c
    else if (o.inPlace) continue
    else if (c === '<' || c === '>') return 'redirect'
    else if (c === '(' || c === ')') return 'shape'
    // 词首的 ~ 要 shell 展开，加了引号就不展开了；词首的 # 后面是注释
    else if ((c === '~' || c === '#') && /^$|\s/.test(s[i - 1] ?? '')) return 'shape'
  }
  return q ? 'shape' : undefined
}

/**
 * 这一段为什么不能给改法；能给返回空。
 * parsed：整条命令按引号切得准（shared/shell/parse.ts 的 splitTop）；piped：这一段的输出接给了管道；
 * doubled：原命令里有连着的两个反斜杠，剥外壳时（unwrapShell）已经并成一个。路径少一个没关系，要搜的词就变了意思
 */
export function noCopy(s: SegCheck, o: { parsed: boolean; piped: boolean; doubled: boolean }): NoCopy | undefined {
  const hit = scan(s.text, { inPlace: !!s.rg, isFind: s.head === 'find' })
  if (hit === 'variable') return hit
  // 切不准时这一段可能是半截，看出来的括号、引号问题不作数
  if (!o.parsed) return 'unparsed'
  if (hit) return hit
  if (o.piped && (OBJECTS.has(s.head) || s.args.some((a) => /^-recurse$/i.test(a.v)))) return 'objects'
  if (s.rg && s.args.some((a) => GREP_ONLY.test(a.v))) return 'foreign'
  if (
    o.doubled &&
    (s.rg ?? (s.converted && isPlan(s.converted) ? s.converted : undefined))?.patterns.some((p) => p.includes('\\'))
  )
    return 'shape'
  const plan = s.converted && isPlan(s.converted) ? s.converted : undefined
  if (!plan) return undefined
  // 起点里的 {a,b}、[ab]、数组 a,b 和目录名里的通配要 shell 展开，换算后会被当成一个路径
  const bare = (p: string) => s.args.some((a) => !a.quoted && a.v.replaceAll('\\', '/') === p.replaceAll('\\', '/'))
  const expands = plan.paths.some((p) => /[*?]/.test(p) || (bare(p) && /[{}[\],]/.test(p)))
  return plan.unsure || expands || plan.globs.includes('') ? 'shape' : undefined
}

/** 不给改法时附的写法示例：找文件和找内容各一个 */
export const copyExample = (files: boolean) =>
  files ? "rg --files <模块目录> -g '*名字*'" : "rg -n '词' <模块目录> -g '*.扩展名'"
