/**
 * 命令要不要弹授权卡（用户 2026-12-21：「缩减要权限的命令，必要的才弹窗」）：以前反过来，只有认得出是只读的才放行，
 * for 循环、PowerShell 的查询、带变量的命令统统弹卡。现在默认放行，只有下面这几类「做了收不回、或者会影响项目外」的才问：
 * - 删文件、删目录（rm、del、Remove-Item、find -delete…），提权、改权限、关机
 * - 版本管理里收不回的：git push / reset --hard / clean / rebase / 丢弃改动，p4 submit / revert / delete / sync，svn commit / revert
 * - 发布、删远端东西：npm publish、gh pr merge / repo delete、docker rm / prune、kubectl delete / apply
 * - 结束进程（kill、taskkill、Stop-Process）、改注册表
 * - 看不出在跑什么的：eval、从管道读命令的 sh（`curl … | sh`）、`powershell -enc`
 * 命令实际在跑哪些程序（剥外壳、循环、`$( … )`）由 ./commands.ts 说了算；这里只登记哪些算「要问」。
 * 认不出的程序和子命令不问：默认放行是用户定的，危险的那几种另有守卫拦（server/hooks/guards-danger.ts）
 */
import { t } from '../i18n.ts'
import { commandsOf, type ShellCommand } from './commands.ts'
import { deletionOf } from './deletions.ts'
import { gitExecKey, gitRestores, subcommandOf } from './subcommands.ts'
import { hasTrait } from './traits/index.ts'

const has = (args: readonly string[], re: RegExp) => args.some((x) => re.test(x))

/** gh 的第二级子命令（`gh pr merge`）；`-R 仓库` 可能写在中间 */
const second = (args: readonly string[], ...subs: string[]) => subs.includes(subcommandOf('gh', args)!.sub)

/** `docker compose … down -v`：连数据卷一起删 */
function composeDown(args: string[]): boolean {
  const s = subcommandOf('docker-compose', args)!
  return s.sub === 'down' && has(s.args, /^(-v|--volumes)$/)
}

/**
 * `p4 set 变量=值` 会写进这台机器的 P4 环境（Windows 上是注册表），连哪个服务器、用哪个工作区会跟着变，要问。
 * 只有 P4IGNORE 不问：它只是换忽略名单的文件名，而 Agent 习惯在每条查询前面带一句
 * （2026-12 的真实命令回放里，弹的卡一半是它）。给整台机器或某个服务设的（-s、-S）照旧要问
 */
const p4SetAsks = (a: string[]) => a.some((x) => x.includes('=') && (has(a, /^-s/i) || !/^P4IGNORE=/i.test(x)))

/** 各工具收不回的子命令；值是额外条件（参数里有这些才算），没有条件就是这个子命令一律要问 */
// 模块状态：常量，加载后不改
const RISKY_SUBS: Record<string, Record<string, ((args: string[]) => boolean) | true>> = {
  git: {
    push: true,
    clean: true,
    rebase: true,
    'filter-branch': true,
    'filter-repo': true,
    'update-ref': (a) => a.includes('-d'),
    reset: (a) => has(a, /^--(hard|merge|keep)$/),
    lfs: (a) => a[0] === 'push',
    subtree: (a) => a[0] === 'push',
    switch: (a) => has(a, /^(-f|--force|--discard-changes)$/),
    branch: (a) => has(a, /^(-D|-d|--delete|-f|--force)$/),
    tag: (a) => has(a, /^(-d|--delete)$/),
    stash: (a) => ['drop', 'clear'].includes(a[0] ?? ''),
    worktree: (a) => a[0] === 'remove' || a[0] === 'prune',
    gc: (a) => a.includes('--prune=now'),
  },
  p4: {
    submit: true,
    revert: true,
    delete: true,
    obliterate: true,
    sync: (a) => !a.includes('-n'),
    flush: true,
    clean: (a) => !a.includes('-n'),
    reconcile: (a) => !a.includes('-n'),
    shelve: (a) => a.includes('-d') || a.includes('-r'),
    unshelve: true,
    undo: (a) => !a.includes('-n'),
    integrate: true,
    copy: true,
    merge: true,
    populate: true,
    move: true,
    passwd: true,
    set: p4SetAsks,
    ...Object.fromEntries(
      ['client', 'workspace', 'change', 'changelist', 'branch', 'label', 'stream', 'user', 'job', 'group'].map((k) => [
        k,
        (a: string[]) => has(a, /^-(d|f|i)$/),
      ]),
    ),
  },
  svn: {
    commit: true,
    ci: true,
    revert: true,
    delete: true,
    del: true,
    rm: true,
    remove: true,
    update: true,
    up: true,
    switch: true,
    merge: true,
    cleanup: (a) => a.includes('--remove-unversioned') || a.includes('--remove-ignored'),
  },
  npm: { publish: true, unpublish: true, deprecate: true },
  pnpm: { publish: true },
  yarn: {
    publish: true,
    npm: (a) => a[0] === 'publish',
    // yarn workspace 包名 publish、yarn workspaces foreach npm publish
    workspace: (a) => a.includes('publish'),
    workspaces: (a) => a.includes('publish'),
  },
  cargo: { publish: true, yank: true },
  dotnet: { nuget: (a) => a[0] === 'push' || a[0] === 'delete' },
  gh: {
    pr: (a) => second(a, 'merge', 'close'),
    repo: (a) => second(a, 'delete', 'archive', 'rename'),
    release: (a) => second(a, 'delete', 'create', 'upload', 'edit'),
    issue: (a) => second(a, 'delete', 'close', 'transfer'),
    secret: true,
    variable: true,
    // 值可以分开写，也可以连着写：-X DELETE、-XDELETE、--method=DELETE
    api: (a) => /(^|\n)(-X\n?=?|--method[\n=])(DELETE|PUT|PATCH|POST)(\n|$)/i.test(a.join('\n')),
  },
  docker: {
    rm: true,
    rmi: true,
    prune: true,
    system: (a) => a[0] === 'prune',
    volume: (a) => ['rm', 'prune'].includes(a[0] ?? ''),
    image: (a) => ['rm', 'prune'].includes(a[0] ?? ''),
    container: (a) => ['rm', 'prune'].includes(a[0] ?? ''),
    push: true,
    // 带 -v 连数据卷一起删；只停容器的 down 不算
    compose: composeDown,
  },
  'docker-compose': { down: (a) => composeDown(['down', ...a]) },
  kubectl: { delete: true, apply: true, replace: true, patch: true, scale: true, drain: true },
}

/** 会推到远端、或把 PR 合进主干的：推送守卫（server/hooks/guards.ts）也用这一份 */
export function pushes(c: ShellCommand): boolean {
  const { sub = '', args = [] } = c.sub ?? {}
  if (c.prog === 'git') return sub === 'push' || (/^(lfs|subtree)$/.test(sub) && args[0] === 'push')
  return c.prog === 'gh' && sub === 'pr' && second(args, 'merge')
}

/** 结束进程、停服务、改注册表：查询的那几种（reg query、sc query、kill -0）不算 */
function changesSystem({ prog, args, more }: ShellCommand): boolean {
  // PowerShell 的 `Get-Process x | kill`：要结束谁从管道来
  if (prog === 'kill') return args.length ? !/^-(0|l|L|-list)$/.test(args[0]) : more
  if (prog === 'reg') return /^(add|delete|import|restore|load|unload|copy)$/i.test(args[0] ?? '')
  // sc 前面可以写机器名（`sc \\server stop x`）；PowerShell 的 sc 是 Set-Content，后面跟的是文件
  if (prog === 'sc')
    return /^(create|delete|config|stop|start|pause|failure|sdset)$/i.test(args.find((a) => !/^\\/.test(a)) ?? '')
  if (prog === 'format') return has(args, /^[a-z]:$/i)
  return /^(killall|pkill|taskkill|stop-process|spps|stop-service|diskpart|mkfs(\..+)?)$/.test(prog)
}

/** 一条命令要问的原因 */
function reason(c: ShellCommand): string {
  if (c.elevated) return t('提权运行')
  if (c.opaque) return c.opaque === 'input' ? t('从输入读命令运行') : t('看不出在运行什么')
  const del = deletionOf(c)
  if (del && !del.vcs) return t('删除文件')
  if (hasTrait(c.prog, 'privileged') || changesSystem(c)) return t('改系统或结束进程')
  if (!c.sub) return ''
  const { sub, args } = c.sub
  // git -c 能把别名、分页器、外部比较换成任意命令；只改输出的键（core.quotepath）不问
  const key = c.prog === 'git' ? gitExecKey(c.sub) : ''
  if (key) return t('git 的 {key} 会运行别的程序', { key })
  if (c.prog === 'git' && gitRestores(c.sub)) return t('{prog} {sub} 做了收不回', { prog: 'git', sub })
  const subs = RISKY_SUBS[c.prog]
  const rule = subs && Object.hasOwn(subs, sub) ? subs[sub] : undefined
  return rule === true || rule?.(args) ? t('{prog} {sub} 做了收不回', { prog: c.prog, sub }) : ''
}

/** 这条命令要不要问：要问时返回原因 */
export function riskyCommand(command: string): string {
  for (const c of commandsOf(command)) {
    // 只是引号里像命令的（./commands.ts 的 guess）不问：docker exec 里跑的、传给别的程序的字
    const why = c.guess ? '' : reason(c)
    if (why) return why
  }
  return ''
}
