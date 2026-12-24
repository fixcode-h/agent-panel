import path from 'node:path'
import type { HookFacts } from '../../shared/hooks/index.ts'
import type { ShellCommand } from '../../shared/shell/commands.ts'
import { deletionOf } from '../../shared/shell/deletions.ts'
import type { Sub } from '../../shared/shell/subcommands.ts'
import { DATA_DIR, TASK_FILES_DIR } from '../store.ts'
import { inWorktree, shellCommands, type GuardCtx } from './guards.ts'
import { dirsAt, here, resolveSearchPath, type PathOs } from './shell-dirs.ts'

/**
 * 危险命令守卫：对话常开「跳过所有确认」或勾过「本对话不再询问」，误删目录、强推、清掉工作区没有任何兜底，这里是最后一道。
 * 只拦明确不可挽回的几类：递归删除根目录、家目录、项目根（或它的上级）、面板数据目录；原分支上 reset --hard / clean /
 * 整目录 checkout；强推；删主干分支；p4 整树 revert / clean、obliterate。项目里的普通子目录（dist、Saved、node_modules）不拦。
 * 子对话自己的独立分支里，reset / clean / checkout 放行（那是它自己的副本）。
 * 一条命令实际跑哪些程序、删什么，都由 shared/shell/ 认（PowerShell、cmd、循环、引号里转手执行的都算）
 */
export function dangerDeny(c: GuardCtx, facts: HookFacts, os: PathOs = here()): string {
  const extras = c.list('extra').filter(Boolean)
  for (const x of shellCommands(facts)) {
    const extra = extras.find((e) => x.text.startsWith(e) || [x.prog, ...x.args].join(' ').startsWith(e))
    const why = extra ? `在设置里列为危险命令（${extra}）` : dangerOf(c, x, os)
    if (why) return `【面板】这条命令${why}，面板拦下了：${x.text.slice(0, 120)}。换一个只影响具体文件的做法。`
  }
  return ''
}

const MAIN_BRANCHES = /^(main|master|trunk)$/

const inside = (dir: string, p: string, os: PathOs) => {
  const r = os.path.relative(os.path.resolve(dir), os.path.resolve(p))
  return r === '' || (!r.startsWith('..') && !os.path.isAbsolute(r))
}

/**
 * 数据目录里属于这个对话自己的地方：独立分支的工作目录（worktrees/ 在数据目录里）、对话目录（tasks/files/<id>，
 * 提示词让 Agent 把临时脚本、测试数据放在它的 tmp/、tests/ 下）。删它们里面的东西是在收拾自己的临时文件，
 * 以前一律按「删面板数据目录」拦，Agent 清理自己建的临时目录、独立分支里删 dist 都被挡住。
 * 只放行目录里面的路径，目录本身和它的上级照样拦
 */
const ownScratch = (c: GuardCtx, p: string, os: PathOs) =>
  [c.cwd, c.project?.path, path.join(TASK_FILES_DIR, c.task.id)].some(
    (d) => !!d && inside(d, p, os) && os.path.relative(d, p) !== '',
  )

/** 「当前目录」的各种写法开头：换成 `.` */
const PWD = /^(\$\{?PWD\}?|\$\(pwd\)|`pwd`|%CD%)(?=[\\/]|$)/i
/** 目录里的全部：`x/*`、`x\*.*`、`.*`（隐藏文件，含 .git） */
const ALL_IN = /(^|[\\/])(\*+(\.\*)?|\.\*)$/

/** 目标是整个目录还是目录里的全部，都换成那个目录 */
const wholeDir = (target: string) => {
  const t = target.replace(PWD, '.')
  return ALL_IN.test(t) ? t.replace(ALL_IN, '$1').replace(/^$/, '.') : t
}

/** 递归删这个目标，删掉的是不是根目录、家目录、整个项目或面板数据 */
function wipes(c: GuardCtx, target: string, dirs: string[], os: PathOs): string {
  const t = wholeDir(target)
  // 直接写 `.`：在哪个目录里都是「删掉当前目录」，照旧一律拦；`cd dist && rm -rf *` 按换到的目录算
  if (/^\.[\\/]*$/.test(target)) return '会递归删除整个目录'
  const root = c.project?.path || c.cwd
  for (const d of dirs) {
    const p = resolveSearchPath(d, t, os)
    if (os.path.parse(p).root === p || inside(p, os.home, os)) return '会递归删除根目录或家目录'
    if (inside(p, root, os) || inside(p, c.cwd, os)) return '会递归删除整个项目（或它的上级目录）'
    if (inside(p, DATA_DIR, os) || (inside(DATA_DIR, p, os) && !ownScratch(c, p, os))) return '会删除面板的数据目录'
  }
  return ''
}

function dangerOf(c: GuardCtx, x: ShellCommand, os: PathOs): string {
  const del = deletionOf(x)
  if (del?.recursive && !del.partial && !del.vcs) {
    const dirs = dirsAt(c.cwd, x, os)
    for (const target of del.targets) {
      const why = wipes(c, target, dirs, os)
      if (!why) continue
      // `cd Saved; Remove-Item * -Recurse`：换过去了没事，没换成就删了整个项目。说清楚，Agent 才知道要把目录写进路径
      return wipes(c, target, dirs.slice(-1), os) ? why : `在前面换目录没成功时${why}（把目录写进要删的路径就不拦）`
    }
  }
  if (!x.sub) return ''
  if (x.prog === 'git') return gitDanger(c, x.sub)
  return x.prog === 'p4' ? p4Danger(c, x.sub, () => dirsAt(c.cwd, x, os), os) : ''
}

function gitDanger(c: GuardCtx, { sub, args }: Sub): string {
  const has = (re: RegExp) => args.some((a) => re.test(a))
  if (sub === 'push' && has(/^(--force(-.*)?(=.*)?|-[a-zA-Z]*f[a-zA-Z]*|\+.+)$/)) return '是强制推送，会覆盖远端的提交'
  const forced = has(/^-[a-zA-Z]*D/) || (has(/^(-d|--delete)$/) && has(/^(-f|--force)$/))
  if (sub === 'branch' && forced && has(MAIN_BRANCHES)) return '会删除主干分支'
  if (inWorktree(c)) return ''
  if (sub === 'reset' && has(/^--hard$/)) return '会丢掉工作区里所有没提交的改动（可能有用户的）'
  const whole = has(/^(\.|\.[\\/]|\*|:\/|:\(top\))$/)
  if (sub === 'clean' && has(/^(-[a-zA-Z]*f[a-zA-Z]*|--force)$/) && !has(/^(-[a-zA-Z]*n[a-zA-Z]*|--dry-run)$/)) {
    // 点名了具体路径的只清那几处，放行；不带路径或者路径是整个目录才拦。-e 后面跟的是排除规则，不是路径
    const paths = args.filter((a, i) => !a.startsWith('-') && !/^(-e|--exclude)$/.test(args[i - 1] ?? ''))
    if (!paths.length || whole) return '会删掉所有没跟踪的文件（可能有用户的）'
  }
  const unstage = sub === 'restore' && has(/^(--staged|-S)$/) && !has(/^(--worktree|-W)$/)
  if ((sub === 'checkout' || sub === 'restore') && whole && !unstage) return '会撤销整个工作区的改动（可能有用户的）'
  return ''
}

/** p4 的整树写法：`//...`、`//depot/...`、`//stream/main/...`，或者本地的项目根（和它的上级）加 `...` */
const p4Whole = (c: GuardCtx, spec: string, dirs: () => string[], os: PathOs) => {
  const dir = /^(.*?)[\\/]?\.\.\.([#@].*)?$/.exec(spec)?.[1]
  if (dir === undefined) return false
  if (spec.startsWith('//')) return dir.split('/').filter(Boolean).length <= 2
  return dirs().some((d) => inside(resolveSearchPath(d, dir || '.', os), c.project?.path || c.cwd, os))
}

function p4Danger(c: GuardCtx, { sub, args }: Sub, dirs: () => string[], os: PathOs): string {
  if (sub === 'obliterate') return '会从服务器上永久删掉文件和它的历史'
  if (sub !== 'revert' && sub !== 'clean') return ''
  // -n 只预览；-a 只还原没改过的；-k 只改服务器记录、不动本地文件；指定了编号的只动自己那个 changelist
  const change = args[args.indexOf('-c') + 1]
  const own = args.includes('-c') && /^\d+$/.test(change ?? '')
  if (args.includes('-n') || (sub === 'revert' && (args.includes('-a') || args.includes('-k') || own))) return ''
  const specs = args.filter((a, i) => !a.startsWith('-') && !/^-[cC]$/.test(args[i - 1] ?? ''))
  if (sub === 'revert' && specs.some((s) => p4Whole(c, s, dirs, os)))
    return '会撤销整个工作区打开的改动（可能有用户的）'
  // p4 clean 不写路径就是当前目录整个清
  if (sub === 'clean' && (specs.length ? specs : ['...']).some((s) => p4Whole(c, s, dirs, os)))
    return '会删掉所有没加进 P4 的文件、还原没签出的改动（可能有用户的）'
  return ''
}
