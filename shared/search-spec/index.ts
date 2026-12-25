/**
 * 搜索规范检查的入口（用户 2026-11-27 定）：把一条命令按段切开，认出其中的搜索段，逐条问 ./rules.ts 的规则，
 * 返回每段的问题和按规范改好的写法。纯函数：路径落在哪由调用方按真实目录判断（scopeOf），单测给假的
 */
import { segHead } from '../command-scope.ts'
import { unwrapShell } from '../shell-command.ts'
import { splitTop, stripHeredocs } from '../shell/parse.ts'
import { copyExample, noCopy, noCopyText } from './copyable.ts'
import { readsPipeOnly } from './filter-args.ts'
import { parseRg } from './rg-args.ts'
import { SEARCH_SPEC_RULES, type Issue, type Scope, type SegCheck } from './rules.ts'
import { CONVERTERS, isPlan, type Converted } from './to-rg.ts'
import { splitWords, type Word } from './words.ts'

export { searchSpecPrompt, SEARCH_BY_TYPE } from './guide.ts'
export type { Scope } from './rules.ts'

export interface SpecCtx {
  /** 工作目录（绝对路径） */
  cwd: string
  /** base 下的 p 换成绝对路径（p 可能是绝对路径、相对路径、Git Bash 的 /g/x） */
  resolve: (base: string, p: string) => string
  /** 绝对路径落在哪 */
  scopeOf: (abs: string) => Scope
  excludes: string[]
}

export interface SegViolation {
  /** 这一段原文 */
  seg: string
  whys: string[]
  /** 按规范改好的这一段：照抄就能跑、再查一遍也合规范的才有 */
  fixed?: string
  /** 能改、但改好的命令照抄会跑不通或意思变了：为什么不给（./copyable.ts） */
  noFixed?: string
  /** 没给改好的命令时附的正确写法 */
  example?: string
  advice: string[]
  /** 这一段只差 2>/dev/null（规则标了 soft 的）：整条命令都只差它时放行，见 softOnly */
  soft: boolean
}

/** 整条命令只差 2>/dev/null、2>$null 这一处：照跑，事后提醒一句，不退回（用户 2026-12-23） */
export const softOnly = (v: SegViolation[]) => v.length > 0 && v.every((x) => x.soft)

// 模块状态：常量，加载后不改
const MOVE = new Set(['cd', 'pushd', 'set-location', 'sl', 'chdir'])
/** 在别的命令输出里过滤时也常用的几个：被管道喂进来、又没给文件时不算搜索 */
// 模块状态：常量，加载后不改
const FILTERS = new Set(['grep', 'egrep', 'fgrep', 'ugrep', 'findstr', 'select-string', 'sls'])

/** 重定向（2>/dev/null、> out.txt）不是程序的参数：换算前去掉，吞报错由 hide-errors 规则按原文认 */
function dropRedirects(words: Word[]): Word[] {
  const out: Word[] = []
  for (let i = 0; i < words.length; i++) {
    const w = words[i]
    if (w.quoted || !/^(?:\d?>>?|\d?>&\d|<|&>)/.test(w.v)) {
      out.push(w)
      continue
    }
    // 只写了符号（2> /dev/null）的，目标在下一个词
    if (/^(?:\d?>>?|<|&>)$/.test(w.v)) i++
  }
  return out
}

/** ls / dir / Get-ChildItem 只看一层是规范写法，带递归才算搜索 */
function recursiveList(head: string, args: Word[]): boolean {
  if (head === 'ls') return args.some((a) => /^-[A-Za-z]*R/.test(a.v) || a.v === '--recursive')
  if (head === 'dir') return args.some((a) => /^\/s$/i.test(a.v))
  return args.some((a) => /^-(recurse|r)$/i.test(a.v))
}

/** 这一段是不是要检查的搜索；是的话程序名（git grep 记成 git-grep） */
function searchHead(seg: string, words: Word[], piped: boolean): { head: string; args: Word[] } | undefined {
  let head = segHead(seg)
  const at = words.findIndex((w) => segHead(w.v) === head)
  let args = at >= 0 ? words.slice(at + 1) : words.slice(1)
  if (head === 'git' && args[0]?.v === 'grep') {
    head = 'git-grep'
    args = args.slice(1)
  }
  // 管道后面没给路径的 rg 读的是前一段的输出（rg … log | rg -i error），不是在目录里搜（2026-12-11 实跑导出被当成从项目根搜拦下）
  if (head === 'rg') return piped && !parseRg(args).paths.length ? undefined : { head, args }
  if (!(head in CONVERTERS)) return undefined
  if (['ls', 'dir', 'get-childitem', 'gci'].includes(head) && !recursiveList(head, args)) return undefined
  if (FILTERS.has(head) && piped) {
    const c = CONVERTERS[head](args, head)
    if (isPlan(c) ? !c.paths.length && !c.globs.length : readsPipeOnly(head, args)) return undefined
  }
  return { head, args }
}

/** 看一段：不是搜索返回空；是的话连同查出来的问题一起给 */
function inspect(
  seg: string,
  piped: boolean,
  base: string,
  ctx: SpecCtx,
): (SegCheck & { issues: Issue[] }) | undefined {
  const hit = searchHead(seg, dropRedirects(splitWords(seg)), piped)
  if (!hit) return undefined
  const rg = hit.head === 'rg' ? parseRg(hit.args) : undefined
  const converted: Converted | undefined = rg ? undefined : CONVERTERS[hit.head](hit.args, hit.head)
  const paths = rg ? rg.paths : converted && isPlan(converted) ? converted.paths : []
  const scopes = (paths.length ? paths : ['']).map((p) => ctx.scopeOf(p ? ctx.resolve(base, p) : base))
  const check = { text: seg, head: hit.head, args: hit.args, rg, converted, scopes, excludes: ctx.excludes }
  return { ...check, issues: SEARCH_SPEC_RULES.map((r) => r.check(check)).filter((x) => !!x) }
}

/** 改好的命令，或者为什么不给；没有能自动改的（换算不出 rg、起点本身就不该搜）都不写，只剩建议 */
function fixOf(
  s: SegCheck & { issues: Issue[] },
  o: Parameters<typeof noCopy>[1] & { passes: (cmd: string) => boolean },
): Pick<SegViolation, 'fixed' | 'noFixed' | 'example'> {
  if (s.converted && !isPlan(s.converted)) return {}
  if (s.issues.some((i) => i.noFix) || !s.issues.some((i) => i.patch)) return {}
  const example = copyExample((s.rg ?? s.converted)?.files ?? false)
  const why = noCopy(s, o)
  if (why) return { noFixed: noCopyText(why), example }
  const fixed = s.issues.reduce((t, i) => i.patch?.(t) ?? t, s.text)
  // 改好的还要再过一遍规范：换成 rg 了、但起点还是项目根又没写类型，照抄会再被退回一次（要补什么在建议里）
  return o.passes(fixed) ? { fixed } : { example }
}

/**
 * 整条切不准时（有 `$( )`、没配对的引号）也要把管道后面的分开：不分的话 `Select-String … | Select-Object -First 30` 整段当成
 * 一个程序的参数，退回时说成「Select-String 的 -First 换不成 rg」（用户 2026-12-25 的真实对话）。引号、括号里的 | 不切
 */
function pipeParts(text: string): { text: string; op: '' | '|' }[] {
  const out: { text: string; op: '' | '|' }[] = []
  let [from, quote, depth] = [0, '', 0]
  const push = (end: number) => out.push({ text: text.slice(from, end), op: out.length ? '|' : '' })
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (quote) {
      if (c === quote) quote = ''
    } else if (c === '"' || c === "'") quote = c
    else if (c === '(' || c === '{') depth++
    else if (c === ')' || c === '}') depth--
    else if (c === '|' && depth === 0) {
      push(i)
      from = i + 1
    }
  }
  // 引号没配上：切的地方不可信，照旧整段看
  if (quote) return [{ text, op: '' }]
  push(text.length)
  return out
}

/** 检查一条命令；全合规范返回空数组 */
export function checkSearchCommand(command: string, ctx: SpecCtx): SegViolation[] {
  const clean = stripHeredocs(unwrapShell(command))
  const strict = splitTop(clean)
  const parts = strict ?? clean.split(/\n|&&|\|\||;/).flatMap(pipeParts)
  const out: SegViolation[] = []
  let base = ctx.cwd
  for (const [n, part] of parts.entries()) {
    const seg = part.text.trim()
    if (!seg) continue
    if (MOVE.has(segHead(seg))) {
      const to = dropRedirects(splitWords(seg))
        .slice(1)
        .find((w) => !w.v.startsWith('-'))
      if (to) base = ctx.resolve(base, to.v)
      continue
    }
    const at = base
    const s = inspect(seg, part.op === '|', at, ctx)
    if (!s?.issues.length) continue
    out.push({
      seg,
      whys: s.issues.map((i) => i.why),
      ...fixOf(s, {
        parsed: !!strict,
        piped: parts[n + 1]?.op === '|',
        doubled: command.includes('\\\\'),
        passes: (cmd) => splitTop(cmd)?.length === 1 && !inspect(cmd, false, at, ctx)?.issues.length,
      }),
      advice: s.issues.map((i) => i.advice).filter((x): x is string => !!x),
      soft: s.issues.every((i) => i.soft),
    })
  }
  return out
}

/** 退回时交给 Agent 的说明（提示词，不翻译） */
export function searchSpecDenyText(v: SegViolation[]): string {
  const items = v
    .slice(0, 4)
    .map((x, n) =>
      [
        `${n + 1}. \`${x.seg.length > 160 ? `${x.seg.slice(0, 160)}…` : x.seg}\``,
        `   问题：${x.whys.join('；')}`,
        ...(x.fixed ? [`   改成：\`${x.fixed}\``] : []),
        ...(x.noFixed ? [`   没给改好的命令：${x.noFixed}`] : []),
        ...x.advice.map((a) => `   ${a}`),
        ...(x.example ? [`   照这个写法自己改：\`${x.example}\``] : []),
      ].join('\n'),
    )
  return [
    '【面板】这条命令里的搜索不符合搜索规范，整条没有执行：',
    ...items,
    '按上面改好、其余部分照原样再跑一次。完整规范见系统提示词「搜索规范」一节（只用 rg；起点写到模块目录；从项目根搜要带文件类型；要搜排除目录就把它写成起点；不加 -r、--no-ignore、2>/dev/null）。',
  ].join('\n')
}
