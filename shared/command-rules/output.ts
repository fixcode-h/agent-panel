/**
 * 一条命令跑完，某一段的输出是不是整段进了上下文。「输出很长」只在这种时候算数：
 * 后面接了 head、rg、Select-Object 过滤，或者写进了文件的，进上下文的只剩几行，再让它交给面板跑只是多一轮；
 * 记下来的字数也不是它自己的（用户 2026-12-25 的真实对话：`p4 opened | rg … | head -20` 因为「输出很长」被拦）
 */
import { commandKey, segHead } from '../command-scope.ts'
import { unwrapShell } from '../shell-command.ts'
import { statements, type Stmt } from '../shell/lex.ts'
import { blankQuoted } from '../shell/parse.ts'

/** 接在管道后面、只留下一部分输出的。tee、cat、sort、ForEach-Object 照样全打出来，不算 */
// 模块状态：常量，加载后不改
const FILTERS = new Set([
  'head',
  'tail',
  'grep',
  'egrep',
  'fgrep',
  'rg',
  'findstr',
  'select-string',
  'sls',
  'where-object',
  'where',
  '?',
  'select-object',
  'select',
  'measure-object',
  'measure',
  'group-object',
  'wc',
  'uniq',
  'sed',
  'awk',
  'jq',
  'cut',
  'out-null',
  'out-file',
  'set-content',
  'add-content',
])

/** 自己不输出、或只输出一两行标题的：和它们写在同一条命令里，字数仍算在那条真正的命令上 */
// 模块状态：常量，加载后不改
const SILENT = new Set([
  '',
  'cd',
  'chdir',
  'pushd',
  'popd',
  'sl',
  'set-location',
  'push-location',
  'pop-location',
  'mkdir',
  'md',
  'touch',
  'rm',
  'cp',
  'mv',
  'echo',
  'printf',
  'write-output',
  'write-host',
  'out-null',
  'date',
  'get-date',
  'true',
  ':',
  'export',
  'set',
  'exit',
])

/** 标准输出写进了文件（只把报错写走的 2> 不算） */
const toFile = (s: Stmt) =>
  s.redirects.length > 0 &&
  /(?:^|[^\d>])(?:1|&|\*)?>>?\s*[^&>\s]/.test(blankQuoted(s.text).replace(/(^|\s)[2-6]>>?\s*(?:&\d|\S+)/g, '$1'))

interface Seen {
  key: string
  head: string
  filtered: boolean
  /** 同一条管道的编号：管道里前后几段是一份输出 */
  pipe: number
}

/** 摊平成一段一段：括号、花括号里的跟着外面那一句，外面过滤了里面的也算过滤了 */
function walk(list: Stmt[], outer: boolean, out: Seen[], n: { pipe: number }) {
  for (const [i, s] of list.entries()) {
    if (s.op !== '|') n.pipe++
    const pipe = n.pipe
    let filtered = outer || toFile(s)
    for (let j = i + 1; !filtered && list[j]?.op === '|'; j++)
      filtered = FILTERS.has(segHead(list[j].text)) || toFile(list[j])
    if (s.nested.length) for (const g of s.nested) walk(g, filtered, out, n)
    // 整句就是一对括号的，里面的已经数过了
    if (!/^[({]/.test(s.text.trim())) out.push({ key: commandKey(s.text), head: segHead(s.text), filtered, pipe })
  }
}

/**
 * key 这条命令（commandKey 的名字）的输出在整条命令里怎么走：
 * whole 整段进上下文，而且没有别的命令混在里面；mixed 也整段进，但混着别的命令的输出，字数分不清是谁的；
 * filtered 过滤过或写进了文件。读不出来的按 whole
 */
export function outputOf(cmd: string, key: string): 'whole' | 'mixed' | 'filtered' {
  const seen: Seen[] = []
  walk(statements(unwrapShell(cmd)), false, seen, { pipe: 0 })
  const mine = seen.filter((s) => s.key === key)
  if (!mine.length) return 'whole'
  if (mine.every((s) => s.filtered)) return 'filtered'
  const pipes = new Set(mine.map((s) => s.pipe))
  return seen.some((s) => !pipes.has(s.pipe) && !s.filtered && !SILENT.has(s.head) && !/^\$/.test(s.head))
    ? 'mixed'
    : 'whole'
}
