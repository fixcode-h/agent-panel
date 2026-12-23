/**
 * 一条命令实际会执行的是哪几个程序：全面板只这一份（ADR 0106 的 2026-12-23 补充）。
 * 授权卡（./risky.ts）、推送守卫和危险命令守卫（server/hooks/）、删文档守卫、P4 签出目标都吃 commandsOf 的结果；
 * 以前四处各写一份，`(git push)`、`git.exe push`、`Remove-Item` 总有一处认得、另一处认不得。
 *
 * 在 ./lex.ts 读出的句子上再做三件事：
 * - 剥外壳：`bash -c`、`cmd /c`、`powershell -Command`、`wsl`、`ssh`、sudo、env、timeout、xargs、find -exec、赋值前缀、
 *   控制流（for / if / do / then / PowerShell 的块）；
 * - 记上下文：前面换过哪些目录、输入从哪来、是不是提权；
 * - 看不出在跑什么的（eval、`curl … | sh`、`powershell -enc`）标 opaque，由用的人决定怎么办。
 * 引号里像命令、但看不出谁会去跑的（`tmux send-keys "x; git push"`）标 guess：守卫宁可多看一眼，授权卡不理它
 */
import { statements, type Stmt, type Word } from './lex.ts'
import { programName } from './parse.ts'
import { gitAliasShell, subcommandOf, type Sub } from './subcommands.ts'
import { hasTrait } from './traits/index.ts'

/** 换目录：to 为空表示看不出换到哪（`cd -`、`cd "$X"`） */
export interface Cd {
  to: string
  /** 一定换成功了才会跑到后面（`cd x && …`）；`cd x; …` 里 cd 失败后面照跑 */
  sure: boolean
  /**
   * 一定跑到过（是这一串的第一句，后面用 `;` 或换行接着）：只要目录在，就换成功了。
   * PowerShell 5 没有 `&&`，`cd Saved; Remove-Item * -Recurse` 是平常写法，不能都当成可能删到项目根
   */
  ran?: boolean
}

export interface ShellCommand {
  /** 程序名：小写、去掉目录和 .exe */
  prog: string
  /** 程序后面的参数，去掉引号，不展开变量 */
  args: string[]
  /** 带子命令的工具（git、p4、npm、gh……）：跳过全局选项后的子命令 */
  sub?: Sub
  /** 这一句的原文 */
  text: string
  /** 在它之前换过的目录，按先后 */
  cds: Cd[]
  /** 管道里它前面的那条：`Get-ChildItem x | Remove-Item` 删什么要看前面 */
  from?: ShellCommand
  /** 还有参数或对象从输入来（管道、xargs） */
  more: boolean
  /** 喂给它的正文（heredoc、`<<<`） */
  input?: string
  /** 提权运行（sudo、runas…） */
  elevated: boolean
  /** 看不出在跑什么：input 是从输入里读命令，dynamic 是运行拼出来的字符串 */
  opaque?: 'input' | 'dynamic'
  guess: boolean
}

interface Ctx {
  cds: Cd[]
  from?: ShellCommand
  /** 在 xargs 后面：参数还有从输入来的 */
  more?: boolean
  elevated: boolean
  guess: boolean
  depth: number
  /** 还能把几段文字当命令再读一遍（整条命令共用）：`eval "$(eval "$(…` 一层套一层会成倍地读 */
  left: { n: number }
}

/** 一句命令剥到一半时手里的东西 */
interface Step {
  st: Stmt
  ctx: Ctx
}

const MAX_DEPTH = 12
const MAX_TEXTS = 300
/** 只记最近几次换目录：一条命令里 cd 几十次的没有意义，都记下来判断会越来越慢 */
const MAX_CDS = 20

/** 只把后面整串交给别的程序跑、自己不干活的。值是带一个值的选项 */
// 模块状态：常量，加载后不改
const WRAPPERS: Record<string, string> = {
  env: '-u --unset -C --chdir',
  timeout: '-k -s --signal --kill-after',
  nohup: '',
  command: '',
  builtin: '',
  exec: '-a',
  time: '-f -o --format --output',
  nice: '-n --adjustment',
  ionice: '-c -n',
  setsid: '',
  stdbuf: '-i -o -e',
  winpty: '',
  watch: '-n --interval',
  call: '',
  start: '-WindowStyle -WorkingDirectory',
  sudo: '-u -g -h -p -C -T -r -t -U --user --group --host --prompt',
  doas: '-u -C',
  gsudo: '-u -i',
}
const ELEVATE = new Set(['sudo', 'doas', 'gsudo', 'su', 'runas']) // 模块状态：常量，加载后不改

/** 写在命令前面的控制词：跳过，看后面 */
// 模块状态：常量，加载后不改
const LEAD = new Set([
  'do',
  'then',
  'else',
  'elif',
  'elseif',
  'if',
  'while',
  'until',
  '!',
  'try',
  'finally',
  'begin',
  'process',
  'end',
])

/** 参数是文字的程序：引号里的分号不是命令（提交说明、搜索词） */
// 模块状态：常量，加载后不改
const TEXT_ARGS = new Set([
  ...['git', 'gh', 'p4', 'svn', 'echo', 'printf', 'write-output', 'write-host', 'curl'],
  ...['grep', 'egrep', 'fgrep', 'rg', 'ag', 'sed', 'awk', 'gawk', 'jq', 'findstr', 'select-string', 'sls'],
])

/** PowerShell switch 的分支（`'rm' { … }`）：带引号的是要比的字，不是程序；块里的命令已经单独读过 */
const isCase = (words: Word[]) => words[0]?.quoteAt === 0 && !words[0].bare && /^\{[\s\S]*\s/.test(words[1]?.v ?? '')

const isGroup = (w: Word) => w.quoteAt !== 0 && /^[@$<>]?[({]|^`/.test(w.v)

/** 这一句前面的赋值、控制词、整组的括号跳过，剩下的从真正的程序名开始 */
function skipLead(words: Word[]): Word[] {
  let w = words
  while (w.length) {
    const { v, quoteAt } = w[0]
    const low = v.toLowerCase()
    // `FOO=1 cmd`
    if (quoteAt !== 0 && /^[A-Za-z_]\w*\+?=/.test(v)) w = w.slice(1)
    // PowerShell 的 `$x = cmd`、哈希表里的 `Name = 值`：等号后面带引号的是字符串，不是命令
    else if (quoteAt !== 0 && /^[-+*/]?=$/.test(w[1]?.v ?? '')) w = w[2]?.quoteAt === 0 ? [] : w.slice(2)
    else if (quoteAt !== 0 && /^\$[\w:]+\+?=/.test(v)) {
      const at = v.indexOf('=') + 1
      const rest = { v: v.slice(at), quoteAt: quoteAt < 0 ? -1 : quoteAt - at, bare: true }
      w = rest.quoteAt === 0 ? [] : rest.v ? [rest, ...w.slice(1)] : w.slice(1)
    } else if (quoteAt !== 0 && low === 'if') w = skipCmdIf(w.slice(1))
    else if (quoteAt !== 0 && LEAD.has(low)) w = w.slice(1)
    // cmd 的 `for %f in (*.x) do 命令`；bash、PowerShell 的 for 头上没有命令，循环体是另外的句子
    else if (quoteAt !== 0 && low === 'for') {
      const at = w.findIndex((x) => x.v.toLowerCase() === 'do')
      w = at < 0 ? [] : w.slice(at + 1)
    } else if (isGroup(w[0])) w = LEAD.has(w[1]?.v.toLowerCase() ?? '') ? w.slice(1) : []
    // PowerShell 的块、函数开头的 `param($a)`：后面同一行就是命令
    else if (quoteAt !== 0 && /^param(\(|$)/.test(low)) w = w.slice(low === 'param' ? 2 : 1)
    // cmd 的 `@命令`（不回显）
    else if (/^@[A-Za-z]/.test(v)) w = [{ ...w[0], v: v.slice(1) }, ...w.slice(1)]
    else break
  }
  return w
}

/** cmd 的 `if [not] exist 路径 命令`、`if "%a%"=="b" 命令`：跳过条件。bash 的 `if 命令` 原样返回 */
function skipCmdIf(words: Word[]): Word[] {
  let w = words
  while (/^(not|\/i)$/i.test(w[0]?.v ?? '')) w = w.slice(1)
  if (/^(exist|defined|errorlevel)$/i.test(w[0]?.v ?? '')) return w.slice(2)
  if (/==/.test(w[0]?.v ?? '')) return w.slice(1)
  if (/^(==|equ|neq|lss|leq|gtr|geq)$/i.test(w[1]?.v ?? '')) return w.slice(3)
  return w
}

/** 跳过程序自己的选项：values 里的选项后面跟一个值 */
function skipOptions(words: Word[], values: string): Word[] {
  const set = new Set(values.split(' '))
  let i = 0
  while (i < words.length && words[i].v.startsWith('-') && words[i].v.length > 1) {
    const a = words[i++].v
    if (a === '--') break
    if (set.has(a)) i++
  }
  return words.slice(i)
}

const vals = (words: Word[]) => words.map((w) => w.v)
const deeper = (ctx: Ctx, over: Partial<Ctx> = {}): Ctx => ({ ...ctx, depth: ctx.depth + 1, ...over })

/** 一段文字当命令再读一遍；读得太多就停下，当成看不出在跑什么。input：喂给它第一句的正文（`ssh 主机 'bash -s' <<EOF`） */
function text(s: string, ctx: Ctx, input?: string): ShellCommand[] {
  if (ctx.left.n-- > 0) {
    const list = statements(s)
    if (input !== undefined && list.length) list[0].input ??= input
    return walk(list, ctx)
  }
  const st: Stmt = { op: '', words: [], text: s, nested: [], redirects: [] }
  return [make('', [], { st, ctx }, { opaque: 'dynamic' })]
}

function make(prog: string, args: string[], { st, ctx }: Step, over: Partial<ShellCommand> = {}): ShellCommand {
  const sub = subcommandOf(prog, args)
  return {
    prog,
    args,
    ...(sub ? { sub } : {}),
    text: st.text,
    cds: ctx.cds,
    ...(ctx.from ? { from: ctx.from } : {}),
    more: !!ctx.from || !!ctx.more,
    ...(st.input !== undefined ? { input: st.input } : {}),
    elevated: ctx.elevated,
    guess: ctx.guess,
    ...over,
  }
}

/**
 * 从输入里读命令的 shell（`curl … | sh`、`bash <<EOF`、`echo "…" | sh`）：看得到正文的读正文；
 * 从别的程序接过来的看不出在跑什么；没有输入（单独一个 `bash`）什么也不跑
 */
function fromInput(prog: string, args: string[], s: Step): ShellCommand[] {
  const { st, ctx } = s
  if (st.input !== undefined) return text(st.input, deeper(ctx))
  if (!ctx.from) return [make(prog, args, s)]
  const { from } = ctx
  const words = from.input ?? (/^(echo|printf|write-output)$/.test(from.prog) ? from.args.join(' ') : '')
  const said = text(words, deeper(ctx, { from: undefined }))
  return [make(prog, args, s, { opaque: 'input' }), ...said]
}

/** bash、sh、zsh：`-c "…"` 读那一串，后面跟脚本文件的就是跑脚本，都没有的从输入读 */
function posixShell(prog: string, words: Word[], s: Step): ShellCommand[] {
  for (let i = 0; i < words.length; i++) {
    const { v } = words[i]
    if (/^-[A-Za-z]*c[A-Za-z]*$/.test(v)) {
      const code = skipOptions(words.slice(i + 1), '-o -O')[0]?.v ?? ''
      // `sh -c "$(curl …)"`：跑的是下载下来的东西
      if (/^\s*(\$\(|`)\s*(curl|wget|irm|iwr)\b/i.test(code)) return [make(prog, vals(words), s, { opaque: 'dynamic' })]
      return text(code, deeper(s.ctx))
    }
    if (v === '--version' || v === '--help') return [make(prog, vals(words), s)]
    if (/^-[A-Za-z]*s$/.test(v)) return fromInput(prog, vals(words), s)
    if (/^-(o|O|-rcfile|-init-file)$/.test(v)) i++
    else if (!v.startsWith('-') && !v.startsWith('+'))
      return [make(prog, vals(words), s, /^<\(|^\/dev\/(stdin|fd)/.test(v) ? { opaque: 'dynamic' } : {})]
  }
  const file = s.st.redirects.find((r) => r.op === '<')?.to
  if (file === undefined) return fromInput(prog, vals(words), s)
  // `bash < <(curl …)` 和 `curl … | bash` 一样
  return [make(prog, vals(words), s, file.startsWith('<(') ? { opaque: 'input' } : {})]
}

/** cmd /c 后面整串是命令；cmd 会先去掉最外面的一层引号（`cmd /c ""C:\a b\git.exe" push"`） */
function cmdShell(words: Word[], s: Step): ShellCommand[] {
  const at = words.findIndex((w) => /^\/{1,2}[ckr]$/i.test(w.v))
  if (at < 0) return fromInput('cmd', vals(words), s)
  const rest = words.slice(at + 1)
  if (rest.length === 1) return text(rest[0].v, deeper(s.ctx))
  const raw = /\/[ckr]\s+"(".*)"\s*$/is.exec(s.st.text)?.[1]
  return raw ? text(raw, deeper(s.ctx)) : exec(rest, { st: s.st, ctx: deeper(s.ctx) })
}

const PS_VALUE =
  /^-(ex\w*|ep|w\w*|v\w*|psc\w*|outputf\w*|of|inputf\w*|if|configurationn\w*|config|custompipename|settingsfile|wd)$/i

function powershell(prog: string, words: Word[], s: Step): ShellCommand[] {
  const run = (rest: Word[]) =>
    rest.length === 1 ? text(rest[0].v, deeper(s.ctx)) : exec(rest, { st: s.st, ctx: deeper(s.ctx) })
  for (let i = 0; i < words.length; i++) {
    const { v } = words[i]
    if (/^-(e|ec|en\w*)$/i.test(v)) return [make(prog, vals(words), s, { opaque: 'dynamic' })]
    if (/^-(c|co\w*)$/i.test(v) && !/^-conf/i.test(v))
      return words[i + 1]?.v === '-' ? fromInput(prog, vals(words), s) : run(words.slice(i + 1))
    if (/^-f(i\w*)?$/i.test(v)) return [make(prog, vals(words), s)]
    if (PS_VALUE.test(v)) i++
    else if (!v.startsWith('-')) return /\.ps1$/i.test(v) ? [make(prog, vals(words), s)] : run(words.slice(i))
  }
  return s.ctx.from || s.st.input !== undefined ? fromInput(prog, vals(words), s) : [make(prog, vals(words), s)]
}

/** ssh 主机 命令…：ssh 把后面的词用空格连起来交给远端的 shell，远端跑的同样要看 */
function ssh(words: Word[], s: Step): ShellCommand[] {
  const rest = skipOptions(words, '-b -c -D -E -e -F -I -i -J -L -l -m -O -o -p -Q -R -S -W -w').slice(1)
  if (rest.length) return text(vals(rest).join(' '), deeper(s.ctx), s.st.input)
  return s.st.input !== undefined ? text(s.st.input, deeper(s.ctx)) : [make('ssh', vals(words), s)]
}

/** PowerShell 的 `Start-Process 程序 -ArgumentList 参数…`：参数常写成一串带逗号的引号，从原文里取 */
function startProcess(words: Word[], s: Step): ShellCommand[] {
  const elevated = s.ctx.elevated || /-verb\s+["']?runas/i.test(s.st.text)
  const at = words.findIndex(
    (w, i) => !w.v.startsWith('-') && !/^-(verb|w\w*|redirect\w+|credential)$/i.test(words[i - 1]?.v ?? ''),
  )
  if (at < 0) return [make('start-process', vals(words), s, { elevated })]
  const raw = /\s-(?:argumentlist|args)\s+([\s\S]+)$/i.exec(s.st.text)?.[1]
  const rest = raw
    ? raw.replace(/["']\s*,\s*["']|["']|@\(/g, ' ')
    : vals(words.slice(at + 1).filter((w) => !w.v.startsWith('-'))).join(' ')
  return text(`"${words[at].v}" ${rest}`, deeper(s.ctx, { elevated, from: undefined }))
}

/** find：自己（-delete 按删除算），加上每个 -exec 后面的命令；`{}` 是找到的文件，和从管道接过来的一样看 from */
function find(words: Word[], s: Step): ShellCommand[] {
  const self = make('find', vals(words), s)
  const out = [self]
  for (let i = 0; i < words.length; i++) {
    if (!/^-(exec|execdir|ok|okdir)$/.test(words[i].v)) continue
    const at = words.findIndex((w, j) => j > i && /^(;|\+|\\+;?)$/.test(w.v))
    const end = at < 0 ? words.length : at
    out.push(...exec(words.slice(i + 1, end), { st: s.st, ctx: deeper(s.ctx, { from: self }) }))
    i = end
  }
  return out
}

/** find 里把范围缩小的条件：有它就不是「整个起点」。`-type l` 这类只挑链接的也算（见 listedWhole） */
const FIND_FILTER =
  /^-(i?name|i?path|i?wholename|i?regex|newer\w*|[mac](time|min)|size|empty|user|group|perm|links|inum|samefile)$/

/** find 只列了最上面几层：不带 -r 的 rm 删不到目录里面，`-exec rm -rf {} +` 照样是全删 */
export const topOnly = (c: ShellCommand) => c.prog === 'find' && c.args.includes('-maxdepth')

/**
 * 只是把一个目录整个列出来的命令（`find .`、`ls`、`Get-ChildItem x -Recurse`）：返回列的是哪些目录。
 * 有筛选条件的、认不出的返回 undefined。后面接 `| xargs rm -rf`、`| Remove-Item`、`-delete` 时就是删整个目录
 */
export function listedWhole(c: ShellCommand): string[] | undefined {
  if (c.prog === 'find') {
    const at = c.args.findIndex((a) => /^[-(!\\]/.test(a))
    const starts = at < 0 ? c.args : c.args.slice(0, at)
    const filtered = c.args.some(
      (a, i) =>
        (FIND_FILTER.test(a) || (/^-x?type$/.test(a) && !/[fd]/.test(c.args[i + 1] ?? ''))) &&
        !/^(!|-not)$/.test(c.args[i - 1] ?? '') &&
        c.args[i + 1] !== '*',
    )
    return filtered ? undefined : starts.length ? starts : ['.']
  }
  if (!/^(ls|dir|gci|get-childitem|get-item|gi)$/.test(c.prog)) return undefined
  const pos: string[] = []
  for (const a of c.args) {
    if (/^-(recurse|r|force|fo|path|literalpath|[1aA]+)$/i.test(a)) continue
    if (a.startsWith('-') || pos.length) return undefined
    pos.push(a)
  }
  const dir = pos[0] ?? '.'
  // `ls a.txt | xargs rm` 只删那一个；带通配的只认「全部」
  return /[*?]/.test(dir.replace(/(^|[\\/])\*(\.\*)?$/, '')) ? undefined : [dir]
}

/** 每种转手执行的程序怎么剥；没登记的就是真正在跑的程序 */
// 模块状态：常量，加载后不改
const PEEL: Record<string, (prog: string, words: Word[], s: Step) => ShellCommand[]> = {
  cmd: (_p, w, s) => cmdShell(w, s),
  powershell,
  pwsh: powershell,
  ssh: (_p, w, s) => ssh(w, s),
  wsl: (_p, w, s) => exec(skipOptions(w, '-d --distribution -u --user --cd'), { ...s, ctx: deeper(s.ctx) }),
  find: (_p, w, s) => find(w, s),
  'start-process': (_p, w, s) => startProcess(w, s),
  saps: (_p, w, s) => startProcess(w, s),
  xargs: (_p, w, s) =>
    exec(skipOptions(w, '-I -n -P -L -s -d -a -E --max-args --max-procs --arg-file --delimiter'), {
      ...s,
      ctx: deeper(s.ctx, { more: true }),
    }),
  // fd 找到的交给后面的命令
  fd: (p, w, s) => {
    const at = w.findIndex((x) => /^(-x|-X|--exec|--exec-batch)$/.test(x.v))
    return [make(p, vals(w), s), ...(at < 0 ? [] : exec(w.slice(at + 1), { ...s, ctx: deeper(s.ctx, { more: true }) }))]
  },
  su: (p, w, s) => {
    const at = w.findIndex((x) => /^(-c|--command)$/.test(x.v))
    return [make(p, vals(w), s), ...(at < 0 ? [] : text(w[at + 1]?.v ?? '', deeper(s.ctx, { elevated: true })))]
  },
  runas: (p, w, s) => [
    make(p, vals(w), s),
    ...text(vals(w.filter((x) => !x.v.startsWith('/'))).join(' '), deeper(s.ctx)),
  ],
  eval: (p, w, s) => dynamic(p, w, s),
  iex: (p, w, s) => dynamic(p, w, s),
  'invoke-expression': (p, w, s) => dynamic(p, w, s),
  // 块里的命令已经单独读过，这里只标「在别处执行」
  'invoke-command': (p, w, s) => [make(p, vals(w), s, { opaque: 'dynamic' })],
  icm: (p, w, s) => [make(p, vals(w), s, { opaque: 'dynamic' })],
  // source 脚本文件和 `bash x.sh` 一样是跑脚本；来自进程替换的才看不出
  source: (p, w, s) => sourced(p, w, s),
  '.': (p, w, s) => sourced(p, w, s),
}

/** 运行拼出来的字符串：看不出在跑什么；写死的那种（`eval "git push"`）顺便读一遍给守卫看 */
function dynamic(prog: string, words: Word[], s: Step): ShellCommand[] {
  if (!words.length && !s.ctx.from) return [make(prog, [], s)]
  return [make(prog, vals(words), s, { opaque: 'dynamic' }), ...text(vals(words).join(' '), deeper(s.ctx))]
}

const sourced = (prog: string, words: Word[], s: Step): ShellCommand[] => [
  make(prog, vals(words), s, /^<\(|^\/dev\/(stdin|fd)/.test(words[0]?.v ?? '') ? { opaque: 'dynamic' } : {}),
]

/** cmd 允许开关紧跟着命令写：`rd/s/q x`、`del/f/q x` */
function splitSwitch(words: Word[]): Word[] {
  const m = words[0]?.quoteAt === -1 && /^(rd|rmdir|del|erase)((?:\/[a-z])+)$/i.exec(words[0].v)
  return m ? [{ ...words[0], v: m[1] }, { ...words[0], v: m[2] }, ...words.slice(1)] : words
}

/** 一句命令剥开外壳，得到真正在跑的程序 */
function exec(words: Word[], s: Step): ShellCommand[] {
  let w = splitSwitch(skipLead(words))
  if (isCase(w)) return []
  let ctx = s.ctx
  for (let n = 0; n < 12 && w.length; n++) {
    const prog = programName(w[0].v)
    const step = { st: s.st, ctx }
    if (ctx.depth > MAX_DEPTH) return [make(prog, vals(w.slice(1)), step, { opaque: 'dynamic' })]
    if (ELEVATE.has(prog)) ctx = { ...ctx, elevated: true }
    const rest = w.slice(1)
    if (Object.hasOwn(WRAPPERS, prog)) {
      w = skipOptions(rest, WRAPPERS[prog])
      // `command -v rm` 只是查一下在不在
      if (prog === 'command' && /^-[vV]$/.test(rest[0]?.v ?? '')) return []
      // timeout 的时长；cmd 的 `start "标题" /wait 程序`
      if (prog === 'timeout') w = w.slice(1)
      if (prog === 'start') while (w.length && (w[0].v === '' || /^\/\w+$/.test(w[0].v))) w = w.slice(1)
      w = skipLead(w)
      if (!w.length && ctx.elevated) return [make(prog, vals(rest), { st: s.st, ctx })]
      continue
    }
    const at = { st: s.st, ctx }
    if (Object.hasOwn(PEEL, prog)) return PEEL[prog](prog, rest, at)
    if (hasTrait(prog, 'shell')) return posixShell(prog, rest, at)
    return [make(prog, vals(rest), at), ...hidden(prog, rest, at)]
  }
  return []
}

/** 参数里还藏着的命令：git 自己会跑的（别名、submodule foreach）算数，别的程序引号里像命令的只是猜 */
function hidden(prog: string, words: Word[], s: Step): ShellCommand[] {
  if (prog === 'git') {
    const sub = subcommandOf('git', vals(words))!
    const each = sub.sub === 'submodule' && sub.args[0] === 'foreach' ? sub.args.slice(1) : []
    return [...gitAliasShell(sub), each.filter((a) => a !== '--recursive').join(' ')].flatMap((x) =>
      x ? text(x, deeper(s.ctx)) : [],
    )
  }
  if (TEXT_ARGS.has(prog)) return []
  const guess = deeper(s.ctx, { guess: true, from: undefined })
  // `docker exec 容器 sh -c "…"`：在别处跑，路径不是本机的，也只当猜的
  const at = words.findIndex((w) => hasTrait(programName(w.v), 'shell') && !w.v.startsWith('/'))
  if (at > 0 && /^-[a-z]*c$/.test(words[at + 1]?.v ?? '')) return text(words[at + 2]?.v ?? '', guess)
  return words.flatMap((w) => (/[;|\n]|&&/.test(w.v) && w.quoteAt >= 0 ? text(w.v, guess).slice(1) : []))
}

/** 换目录的命令：换到哪 */
function cdTarget(c: ShellCommand): string | undefined {
  if (!/^(cd|chdir|pushd|sl|set-location|push-location)$/.test(c.prog)) return undefined
  const to = c.args.filter((a) => !/^(\/d|-(path|literalpath|p|l|stackname)|--)$/i.test(a))[0]
  // `cd` 不带参数：bash 回家目录
  if (to === undefined) return c.prog === 'cd' ? '~' : ''
  // cmd 的变量（`cd /d %ROOT%`、`%~dp0`）同样看不出换到哪
  if (/%~|%(?!(USERPROFILE|CD)%)\w+%/i.test(to)) return ''
  return /^-$|\$(?!HOME\b|\{HOME\}|env:(USERPROFILE|HOME)\b)|`/i.test(to) ? '' : to
}

function walk(list: Stmt[], outer: Ctx): ShellCommand[] {
  const out: ShellCommand[] = []
  let { cds } = outer
  let last: ShellCommand | undefined
  for (const st of list) {
    // 不是用 && 接着的：前面的 cd 可能没成功
    if (st.op && st.op !== '&&' && st.op !== '|' && cds.some((x) => x.sure || x.ran)) {
      const next = st.op === ';' || st.op === '\n'
      cds = cds.map((x) => ({ to: x.to, sure: false, ...(next && x.ran ? { ran: true } : {}) }))
    }
    const from = st.op === '|' ? last : st === list[0] ? outer.from : undefined
    const ctx: Ctx = { ...outer, cds, from }
    // 套得太深的不再往里读，当成看不出在跑什么
    if (st.nested.length && ctx.depth > MAX_DEPTH) out.push(make('', [], { st, ctx }, { opaque: 'dynamic' }))
    else for (const body of st.nested) out.push(...walk(body, deeper(ctx)))
    const cmds = exec(st.words, { st, ctx })
    out.push(...cmds)
    // 只有括号的一句（`(cat a) | sh`）当成「前面有东西」
    last = cmds[0] ?? (st.nested.length ? make('', [], { st, ctx }) : last)
    const cd = cmds.length === 1 ? cdTarget(cmds[0]) : undefined
    // `if cd x`、`cmd /c "cd x"` 这种不是自己打头的不算一定跑到
    const ran = st === list[0] && !!st.words[0] && programName(st.words[0].v) === cmds[0]?.prog
    if (cd !== undefined) cds = [...cds.slice(1 - MAX_CDS), { to: cd, sure: true, ...(ran ? { ran } : {}) }]
    else if (/^(popd|pop-location)$/.test(cmds[0]?.prog ?? '')) cds = cds.slice(0, -1)
  }
  return out
}

/** 这条命令实际会执行的程序，按先后 */
export const commandsOf = (command: string): ShellCommand[] =>
  walk(statements(command), { cds: [], elevated: false, guess: false, depth: 0, left: { n: MAX_TEXTS } })
