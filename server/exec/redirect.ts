/**
 * 补充（插话）排着时，什么时候值得为它停下正在执行的命令。
 *
 * 只有「这一批工具跑完才会取补充」的 CLI（Pi 这种）才需要停下命令（见 rpc.redirect）。
 * 原来只要有一条命令超过 8 秒就无条件停，`git worktree list`、`rg` 这种只读命令也被打断重跑：
 * 用户发一条消息，正在读的代码就白读了。只读命令应当等它自然跑完（Pi 跑完这批工具就会取补充），
 * 只有真卡住的才按更长的阈值兜底停下；会改文件、装依赖、跑测试这些命令才按短阈值打断。
 */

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
 * 只读的 p4 子命令（用户 2026-12-17：p4 describe 这类纯查询每条都弹授权卡）：只问服务器或读本地记录，不改文件、不动 changelist。
 * p4 set 只认列出（不带 X=Y），带赋值是改本机 P4 环境（Windows 注册表）；client -o / change -o 带 -o，被下面的写盘提示挡掉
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
    'streams',
    'labels',
  ].map((cmd) => ({ cmd, allow: () => true })),
  { cmd: 'set', allow: (args) => args.every((a) => /^-[qs]$/.test(a)) },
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

/** 这些出现在任何位置都说明命令会写盘或者会派生新的命令，一律不当只读 */
const WRITE_HINTS = ['>', '-delete', '-exec', '-execdir', '-fprint', '-fls', '--write', '--fix', '--output', '-o ']

/** 命令分段后的每一段都得是只读的：`ls && rm -rf x` 不能算 */
function readOnlyPart(part: string): boolean {
  const text = part.trim().replace(/^[({\s]+/, '')
  if (!text) return false
  if (WRITE_HINTS.some((h) => text.includes(h))) return false
  const words = text.split(/\s+/)
  const head = (words[0] ?? '').toLowerCase()
  if (!head) return false
  // 这些会把真正干的活藏在后面的命令里
  if (['sudo', 'timeout', 'xargs', 'watch', 'env', 'then', 'do'].includes(head)) return false
  const rest = words.slice(1)
  if (head === 'gh') {
    const verbs = READ_ONLY_GH[(rest[0] ?? '').toLowerCase()]
    return !!verbs?.includes((rest[1] ?? '').toLowerCase()) && !rest.some((a) => /^(--watch|-w|--web)$/.test(a))
  }
  if (SHORT_WAIT_HEADS.includes(head)) return false
  if (head === 'git') {
    const sub = (rest[0] ?? '').toLowerCase()
    const hit = READ_ONLY_GIT.find((x) => x.cmd === sub)
    return hit ? hit.allow(rest.slice(1)) : false
  }
  // 子命令前带全局选项（p4 -c ws submit）不认，照常问
  if (head === 'p4') {
    const hit = READ_ONLY_P4.find((x) => x.cmd === (rest[0] ?? '').toLowerCase())
    return hit ? hit.allow(rest.slice(1)) : false
  }
  if (head === 'svn') return READ_ONLY_SVN.includes((rest[0] ?? '').toLowerCase())
  return READ_ONLY_HEADS.includes(head)
}

/**
 * 这条命令是不是只读的（跑完就结束，不会改文件、不会等外部状态）。
 * 认不出来的一律当不是：宁可打断得早一点，也不要让用户的补充无限期等下去。
 */
export function readOnlyCommand(command: string): boolean {
  const text = command.trim()
  if (!text) return false
  const parts = text.split(/\|\||&&|[;\n|]/)
  if (!parts.length) return false
  return parts.every(readOnlyPart)
}

/** 还在跑的命令：怎么判读、从什么时候开始 */
export interface RunningCommand {
  /** 工具调用的类别：只关心 run（命令） */
  kind: string
  /** 命令原文 */
  label: string
  /** 开始的时间戳（毫秒） */
  startedAt: number
}

/** 两个阈值：普通命令跑这么久就停；只读命令等它自然跑完，卡住了才在这么久之后停 */
export interface RedirectLimits {
  command: number
  readOnly: number
}

/**
 * 补充排着时还要等多久才停下命令，`undefined` 表示不用计时（没有可停的命令）。
 * 返回 0 或负数表示现在就停。
 */
export function redirectWait(commands: RunningCommand[], now: number, limits: RedirectLimits): number | undefined {
  const run = commands.filter((x) => x.kind === 'run')
  if (!run.length) return undefined
  const deadline = Math.min(
    ...run.map((x) => x.startedAt + (readOnlyCommand(x.label) ? limits.readOnly : limits.command)),
  )
  return deadline - now
}

/**
 * 补充排在正在执行的命令后面、命令跑了这么久还没完：停下命令让 CLI 马上处理补充（见 rpc.redirect）。
 * 会改文件、装依赖、跑测试的命令按这个阈值打断；只读命令（ls、rg、git log、git worktree list）
 * 跑完这批工具就会被取走，等它自然结束，真卡住了才按 REDIRECT_READONLY_AFTER_MS 兜底（见 redirectWait）
 */
// 测试用环境变量缩短，免得端到端测试真的等
const REDIRECT_AFTER_MS = Number(process.env.AGENT_PANEL_REDIRECT_MS) || 8000
/** 只读命令卡住时的兜底：比普通命令宽得多，让读代码、看历史的命令先跑完 */
const REDIRECT_READONLY_AFTER_MS =
  Number(process.env.AGENT_PANEL_REDIRECT_READONLY_MS) || Math.max(REDIRECT_AFTER_MS * 5, 40_000)
/** runner 用的两个阈值（以前写在 runner.ts 里） */
export const REDIRECT_LIMITS: RedirectLimits = { command: REDIRECT_AFTER_MS, readOnly: REDIRECT_READONLY_AFTER_MS }
/** 停下命令后跟补充一起交给模型的说明 */
export const REDIRECT_NOTE =
  '（面板说明：用户在你执行命令时发来了下面的消息。为了马上回应，刚才还在执行的命令已被中断：这条命令已经取消，它的输出不完整，不要当成结果使用。先回应用户；之后如果还需要那条命令的结果，重新执行。需要等待的命令（sleep、轮询 CI、长时间的测试或编译）不要在前台阻塞，用后台命令执行或直接告诉用户你在等什么。）'
