/**
 * 一条命令是不是只读的（跑完就结束，不改文件、不等外部状态）。在用的三处：
 * - 自动放行（server/grants/auto.ts 的 safeKind）：平常只决定小标，要不要弹卡由 ./risky.ts 定；权限选了「只读」的那一档
 *   （CLI 定义的 askWrites）只放行这里认得出的，所以能写文件、能带出别的命令的选项要在 WRITES 里挡掉；
 * - 这一轮动没动手（server/exec/turn-info.ts）；
 * - 插话时要不要停下正在跑的命令（server/exec/redirect.ts，只读的等它跑完）。
 * 只读不能只看程序名：git、p4、svn、gh 要看子命令和参数，所以规则写在这里，不进 ./traits/ 的名单。
 * 认不出来的一律当不是
 */
import { commandsOf } from './commands.ts'
import { blankQuoted, splitTop } from './parse.ts'
import { subcommandOf, type Sub } from './subcommands.ts'
import { hasTrait } from './traits/index.ts'

/** 会写东西或者会长时间占着前台的命令：按短阈值打断 */
const SHORT_WAIT_HEADS = [
  'sleep',
  'npm',
  'pnpm',
  'yarn',
  'npx',
  'node',
  'deno',
  'bun',
  'python',
  'python3',
  'pip',
  'pytest',
  'make',
  'cmake',
  'cargo',
  'go',
  'gh',
  'docker',
  'kubectl',
  'tsc',
  'vite',
  'jest',
  'vitest',
  'playwright',
]

/** 明确只读的命令头：跑完就结束，不会改仓库，也不会一直等外部状态 */
const READ_ONLY_HEADS = [
  'ls',
  'dir',
  'cat',
  'head',
  'tail',
  'pwd',
  'echo',
  'printf',
  'wc',
  'tree',
  'file',
  'stat',
  'du',
  'df',
  'which',
  'where',
  'type',
  'rg',
  'grep',
  'find',
  'fd',
  'ag',
  'ack',
  'jq',
  // 只换目录、只排序截取输出：组合在只读命令里常见（`cd x && rg … | sort | uniq -c`）
  'cd',
  'sort',
  'uniq',
  'cut',
  'nl',
  'basename',
  'dirname',
  'realpath',
  // Windows：PowerShell 的只读 cmdlet 和常用别名（用户 2026-12-18：Windows 上只读命令每条都弹卡）。
  // 带脚本块的（Where-Object、ForEach-Object）能藏别的命令，不收
  'get-content',
  'gc',
  'get-childitem',
  'gci',
  'get-item',
  'get-location',
  'gl',
  'select-string',
  'sls',
  'test-path',
  'resolve-path',
  'split-path',
  'join-path',
  'get-command',
  'gcm',
  'get-filehash',
  'measure-object',
  'select-object',
  'sort-object',
  'format-table',
  'format-list',
  'out-string',
  'findstr',
  'more',
  // 只换当前目录、只往输出里打字（用户 2026-12-21：`$env:P4IGNORE = …; Push-Location …; Write-Output '--- p4 opened ---'; p4 opened`
  // 这种查询每条都弹卡）。Write-Output 后面跟的东西已经被上面的写盘提示和 $ 检查挡过
  'push-location',
  'pushd',
  'pop-location',
  'popd',
  'set-location',
  'sl',
  'chdir',
  'write-output',
  'write-host',
  'out-null',
  'get-date',
  'group-object',
  'compare-object',
  'convertto-json',
  'convertfrom-json',
  'get-itemproperty',
]

/** 只读的 git 子命令：git 要单独看子命令，`git log` 和 `git commit` 差别太大 */
const READ_ONLY_GIT: { cmd: string; allow: (args: string[]) => boolean }[] = [
  { cmd: 'log', allow: () => true },
  { cmd: 'show', allow: () => true },
  { cmd: 'diff', allow: () => true },
  { cmd: 'status', allow: () => true },
  { cmd: 'blame', allow: () => true },
  { cmd: 'ls-files', allow: () => true },
  { cmd: 'rev-parse', allow: () => true },
  { cmd: 'rev-list', allow: () => true },
  { cmd: 'describe', allow: () => true },
  { cmd: 'shortlog', allow: () => true },
  { cmd: 'show-ref', allow: () => true },
  // git branch -D / git tag v1 / git remote add 都是写操作，只认列出来的只读参数
  {
    cmd: 'branch',
    allow: (args) => args.every((a) => /^(-[arv]+|--list|--all|--remotes|--verbose|--show-current)$/.test(a)),
  },
  { cmd: 'tag', allow: (args) => args.length === 0 || args.every((a) => /^(-l|--list)/.test(a)) },
  {
    cmd: 'remote',
    allow: (args) => args.length === 0 || args.every((a) => /^(-v|--verbose|show)$/.test(a)),
  },
  { cmd: 'config', allow: (args) => args.some((a) => /^(--get|--get-all|--list|-l)/.test(a)) },
  { cmd: 'worktree', allow: (args) => args.length === 0 || args[0] === 'list' },
  { cmd: 'stash', allow: (args) => args[0] === 'list' },
]

/**
 * 子命令前面的全局选项里，不改子命令做什么的那些；出现别的就不当只读：
 * - git：换目录、不分页；`-c` 只认改显示和署名的键（能把 core.pager、alias 换成任意命令）
 * - p4：选连哪、用谁、换个输出格式；-x（从文件读参数）、-P（密码）不认
 */
// 模块状态：常量，加载后不改
const PLAIN_GLOBALS: Record<string, (key: string, value: string) => boolean> = {
  git: (k, v) =>
    /^(-C|--no-pager|-P|--no-optional-locks|--literal-pathspecs)$/.test(k) ||
    (k === '-c' &&
      /^(core\.(quotepath|abbrev|longpaths|autocrlf)|(color|column|log|i18n|advice|status)\.\w+|user\.(name|email))=/i.test(
        v,
      )),
  p4: (k) => /^(-[cpudHCQzrLsqI]|-ztag|-z[a-z]+=\S+|-[cpudHCQzrL][^\s-]\S*)$/.test(k),
}

/** 只读判断用的子命令：前面有改变含义的全局选项时返回空 */
function plainSub(prog: string, args: readonly string[]): Sub | undefined {
  const sub = subcommandOf(prog, args)
  return sub?.globals.every(([k, v]) => PLAIN_GLOBALS[prog](k, v)) ? sub : undefined
}

/** p4 的「输出表单」子命令：带 -o 只是把表单打到输出里（p4 client -o），不带 -o 是改表单 */
const P4_SPECS = ['client', 'workspace', 'change', 'changelist', 'branch', 'label', 'stream', 'user', 'job', 'group'] // 模块状态：常量，加载后不改

/**
 * 只读的 p4 子命令（用户 2026-12-17：p4 describe 这类纯查询每条都弹授权卡）：只问服务器或读本地记录，不改文件、不动 changelist。
 * p4 set 只认列出（不带 X=Y），带赋值是改本机 P4 环境（Windows 注册表）；预览类（reconcile -n、sync -n）、表单 -o 也算
 */
const READ_ONLY_P4: { cmd: string; allow: (args: string[]) => boolean }[] = [
  ...[
    'describe',
    'opened',
    'fstat',
    'changes',
    'changelists',
    'filelog',
    'where',
    'info',
    'have',
    'files',
    'dirs',
    'diff2',
    'annotate',
    'users',
    'clients',
    'workspaces',
    'streams',
    'labels',
    'branches',
    'depots',
    'jobs',
    'fixes',
    'sizes',
    'counters',
    'interchanges',
    'integrated',
    'grep',
    'status',
  ].map((cmd) => ({ cmd, allow: () => true })),
  { cmd: 'set', allow: (args) => args.every((a) => /^-[qs]$/.test(a)) },
  // p4 print -o 是写到本地文件
  { cmd: 'print', allow: (args) => !args.some((a) => a.startsWith('-o')) },
  { cmd: 'reconcile', allow: (args) => args.includes('-n') },
  { cmd: 'sync', allow: (args) => args.includes('-n') },
  { cmd: 'login', allow: (args) => args.length === 1 && args[0] === '-s' },
  // 不带 -d / -s 时 p4 diff 会起 P4DIFF 设的外部比较程序（可能是个窗口，一直等着）
  { cmd: 'diff', allow: (args) => args.some((a) => /^-[ds]/.test(a)) },
  ...P4_SPECS.map((cmd) => ({
    cmd,
    allow: (args: string[]) => args.includes('-o') && !args.some((a) => /^-[dfiDu]$/.test(a)),
  })),
]

/** 只读的 svn 子命令：只问服务器或读工作副本的记录 */
const READ_ONLY_SVN = [
  'info',
  'status',
  'st',
  'stat',
  'log',
  'diff',
  'di',
  'list',
  'ls',
  'cat',
  'blame',
  'annotate',
  'praise',
  'propget',
  'pget',
  'proplist',
  'plist',
] // 模块状态：常量，加载后不改

/**
 * 只读的 gh 用法：`gh <对象> <看>`。gh 整体在 SHORT_WAIT_HEADS 里（gh pr merge、gh run watch 会改东西或一直等），
 * 这里只放行看一眼就结束的；带 --watch / --web 的不算（一直等、开浏览器）
 */
const READ_ONLY_GH: Record<string, string[]> = {
  pr: ['view', 'list', 'status', 'checks', 'diff'],
  issue: ['view', 'list', 'status'],
  run: ['view', 'list'],
  repo: ['view', 'list'],
  release: ['view', 'list'],
  workflow: ['view', 'list'],
  auth: ['status'],
} // 模块状态：常量，加载后不改

/**
 * 这些出现在任何位置都说明命令会写盘或者会派生新的命令，一律不当只读。
 * 短选项 -o 不在这里：它在 rg、grep 里是只输出匹配的部分，在 find 里是「或者」，真写文件的（sort、tree）登记在 WRITES
 */
const WRITE_HINTS = ['>', '-delete', '-exec', '-execdir', '-fprint', '-fls', '--write', '--fix', '--output']

/** 程序本身只读、但带了这些参数就会写文件或跑别的程序的（选项能和值、别的短选项连着写：`sort -uo out`、`sort -oout`） */
// 模块状态：常量，加载后不改
const WRITES: Record<string, (args: string[]) => boolean> = {
  // 列出 GNU sort 能连写的短选项：`sort -Property Name`（PowerShell 的别名）不是 -o
  // GNU 的长选项能只写开头几个字母（`--out=x`、`--comp=sh`）
  sort: (a) => a.some((x) => /^(-[bcCdfghiMmnRrsuVz]*o|--(o|comp)|\/o$)/i.test(x)),
  tree: (a) => a.some((x) => /^-[a-zA-Z]*o/.test(x)),
  // uniq 的第二个文件名是输出文件（单独的 - 是从输入读，也占一个）；-f / -s / -w 带一个数字
  uniq: (a) => a.filter((x, i) => !/^-./.test(x) && !/^-[fsw]$/.test(a[i - 1] ?? '')).length > 1,
  // -x / -X 对每个结果跑一条命令；-e tsx 是扩展名
  fd: (a) => a.some((x, i) => /^-[a-df-zA-Z]*[xX]/.test(x) && !/^-e$/.test(a[i - 1] ?? '')),
  find: (a) => a.some((x) => /^-ok(dir)?$/.test(x)),
  file: (a) => a.some((x) => /^(-[a-zA-Z]*C|--compile)/.test(x)),
  ag: (a) => a.some((x) => x.startsWith('--pager')),
  ack: (a) => a.some((x) => x.startsWith('--pager')),
  // --pre 对每个文件先跑一条命令
  rg: (a) => a.some((x) => /^--(hostname-bin|pre)(=|$)/.test(x)),
  svn: (a) => a.some((x) => /^--(diff-cmd|diff3-cmd|editor-cmd|config-)/.test(x)),
}

/**
 * 只给这条命令里的程序看、设了也不会让后面换一个程序去跑的环境变量。PATH、P4DIFF、P4EDITOR、NODE_OPTIONS 这类会，不在里面；
 * P4PASSWD 是凭据，也不在里面
 */
const SAFE_SET_ENV =
  /^(P4(IGNORE|CLIENT|PORT|USER|CONFIG|CHARSET|COMMANDCHARSET|HOST)|LANG|LC_[A-Z]+|NO_COLOR|TERM|COLUMNS)$/i

/** 字面量的值：不带变量、子表达式 */
const LITERAL = /^('[^']*'|"[^"$`\\]*"|[^\s'"$`;|&<>()]+)$/

/**
 * 这一段只是设一个无害的环境变量：PowerShell 的 `$env:P4IGNORE = '.p4ignore'`、sh 的 `P4CLIENT=ws`。
 * 只读判断和「本对话不再询问」的规则都把它当中性的一段：不影响整条是不是只读，也不单独记规则
 */
export function envSetPart(part: string): boolean {
  const text = part.trim()
  const ps = /^\$env:([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.+)$/i.exec(text)
  if (ps) return SAFE_SET_ENV.test(ps[1]) && LITERAL.test(ps[2].trim())
  const sh = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)=(\S*)$/.exec(text)
  return !!sh && SAFE_SET_ENV.test(sh[1]) && (!sh[2] || LITERAL.test(sh[2]))
}

/** sh 写法放在命令前面的无害环境变量（`P4CLIENT=ws p4 opened`）：跳过它们，返回程序名所在的位置 */
function skipSafeEnv(words: readonly string[]): number {
  let i = 0
  while (i < words.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(words[i]) && envSetPart(words[i])) i++
  return i
}

/** 不带参数就能调的、会改东西的方法：`gci *.tmp | % Delete` 和取属性的 `% FullName` 写法一样 */
// 模块状态：常量，加载后不改
const MUTATORS =
  /^(delete|kill|create\w*|append\w*|open\w*|encrypt|decrypt|close\w*|dispose|stop|start|pause|continue)$/i

/**
 * PowerShell 的 ForEach-Object / Where-Object：脚本块里能藏任意命令，所以只认「只取属性、只做比较」的
 * （`% { $_.FullName }`、`Where-Object { $_.Name -like '*.luac' }`、`Where-Object Name -like '*.luac'`）：
 * 没有括号（调方法、子表达式）、没有别的变量
 */
function safeFilter(rest: string): boolean {
  const bare = blankQuoted(rest).trim()
  if (/[()[\];|&<>`@,]/.test(bare)) return false
  const block = bare.startsWith('{')
  const body = block ? bare.replace(/^\{|\}$/g, '') : bare
  if (/[{}]/.test(body)) return false
  const tokens = body.split(/\s+/).filter(Boolean)
  // 块里只能是 `$_.属性`、比较运算符和字面量；不带块的简写（`Where-Object Name -like 'x'`、`% FullName`）第一个词是属性名。
  // 出现别的词（`Remove-Item $_`）就是在块里跑命令
  return (
    tokens.length > 0 &&
    tokens.every(
      (w, i) =>
        /^\$(_|PSItem)(\.\w+)*$/i.test(w) ||
        /^\$(true|false|null)$/i.test(w) ||
        /^-(not|and|or|eq|ne|gt|ge|lt|le|c?like|c?notlike|c?match|c?notmatch|contains|notcontains|in|notin|is|isnot)$/i.test(
          w,
        ) ||
        /^(''|""|\d+(\.\d+)?)$/.test(w) ||
        (!block && i === 0 && /^\w+(\.\w+)*$/.test(w) && !MUTATORS.test(w)),
    )
  )
}

const FILTER_HEADS = ['foreach-object', '%', 'where-object', '?'] // 模块状态：常量，加载后不改

/** 命令分段后的每一段都得是只读的：`ls && rm -rf x` 不能算 */
function readOnlyPart(part: string): boolean {
  const text = part.trim().replace(/^[({\s]+/, '')
  if (!text) return false
  if (envSetPart(text)) return true
  // 引号里的 `>`、`--fix` 是字（`Write-Output '--- a > b ---'`），不是重定向
  const bare = blankQuoted(text)
  const all = text.split(/\s+/)
  const words = all.slice(skipSafeEnv(all))
  const head = (words[0] ?? '').toLowerCase()
  if (!head) return false
  const rest = words.slice(1)
  // p4 的 -o 是把表单打到输出里，不是写文件：p4 自己看，只挡重定向
  if (head === 'p4') {
    if (bare.includes('>')) return false
    const sub = plainSub('p4', rest)
    const hit = sub && READ_ONLY_P4.find((x) => x.cmd === sub.sub)
    return !!sub && !!hit && hit.allow(sub.args)
  }
  if (WRITE_HINTS.some((h) => bare.includes(h))) return false
  // 这些会把真正干的活藏在后面的命令里
  if (hasTrait(head, 'handoff', 'privileged', 'shell') || ['then', 'do'].includes(head)) return false
  if (FILTER_HEADS.includes(head)) return safeFilter(text.slice(text.indexOf(words[0]) + words[0].length))
  if (head === 'gh') {
    const verbs = READ_ONLY_GH[(rest[0] ?? '').toLowerCase()]
    return !!verbs?.includes((rest[1] ?? '').toLowerCase()) && !rest.some((a) => /^(--watch|-w|--web)$/.test(a))
  }
  if (SHORT_WAIT_HEADS.includes(head) || WRITES[head]?.(rest)) return false
  if (head === 'git') {
    const sub = plainSub('git', rest)
    const hit = sub && READ_ONLY_GIT.find((x) => x.cmd === sub.sub)
    return !!sub && !!hit && hit.allow(sub.args)
  }
  if (head === 'svn') return READ_ONLY_SVN.includes((rest[0] ?? '').toLowerCase())
  return READ_ONLY_HEADS.includes(head)
}

/**
 * 藏在参数里的活：PowerShell 会先跑参数里的 `( … )`、`{ … }`（`Write-Output (npm install)`），还能在结果上调方法、
 * 改属性（`(Get-Item a).Delete()`、`(Get-Item a).IsReadOnly = $true`），只看每段开头的程序名全是只读的。
 * 调方法、改属性一律不算只读；括号里跑哪些程序由 ./commands.ts 认，每条也得是只读的。
 * 不像程序名的（`0..5`、`$_.Length`）是值，不看；`@{u}`、`${x}` 是 git 的写法和变量名，先去掉
 */
function hidesWork(command: string): boolean {
  if (/[\w)\]](\.|::)\w+\(|\)(\.\w+)+\s*[-+*/]?=/.test(blankQuoted(command))) return true
  return commandsOf(command.replace(/[$@]\{[\w-]+\}/g, '')).some(
    (c) => !!c.opaque || (!c.guess && /^[a-z][\w.-]*$/i.test(c.prog) && !readOnlyPart(c.text)),
  )
}

/**
 * 这条命令是不是只读的（跑完就结束，不会改文件、不会等外部状态）。
 * 认不出来的一律当不是：宁可打断得早一点，也不要让用户的补充无限期等下去。
 */
export function readOnlyCommand(command: string): boolean {
  const text = command.trim()
  if (!text) return false
  // 按引号切（rg "A|B" 是一段）；带反引号、$( )、heredoc 这类切不准的不当只读
  const parts = splitTop(text)
  if (!parts?.length) return false
  // 单独的 & 是放后台：不会「跑完就结束」
  return parts.every((p) => p.op !== '&' && readOnlyPart(p.text)) && !hidesWork(text)
}
