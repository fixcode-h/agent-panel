/**
 * 命令要不要弹授权卡（用户 2026-12-21：「缩减要权限的命令，必要的才弹窗」）：以前反过来，只有认得出是只读的才放行，
 * for 循环、PowerShell 的查询、带变量的命令统统弹卡。现在默认放行，只有下面这几类「做了收不回、或者会影响项目外」的才问：
 * - 删文件、删目录（rm、del、Remove-Item、find -delete…），提权、改权限、关机
 * - 版本管理里收不回的：git push / reset --hard / clean / rebase / 丢弃改动，p4 submit / revert / delete / sync，svn commit / revert
 * - 发布、删远端东西：npm publish、gh pr merge / repo delete、docker rm / prune、kubectl delete / apply
 * - 结束进程（kill、taskkill、Stop-Process）、改注册表
 * - 看不出在跑什么的：eval、source、从管道读命令的 sh（`curl … | sh`）
 * `sh -c "…"`、`xargs rm`、`$( … )` 里藏的命令也拆出来看。认不准时按「藏着别的命令」处理，宁可多问。
 * 返回要问的原因（给卡片和测试看），空串表示不用问
 */
import { t } from '../i18n.ts'
import { programName, shellParts, shellWords, skipEnv } from './parse.ts'
import { gitSubcommand, p4Subcommand } from './read-only.ts'
import { hasTrait } from './traits/index.ts'

/** 只把后面整串交给别的程序跑、自己不干活的：剥掉看后面 */
const WRAPPERS = new Set(['xargs', 'env', 'timeout', 'nohup', 'time', 'nice', 'call', 'start', 'command', 'builtin']) // 模块状态：常量，加载后不改

/** 看不出在跑什么：后面的东西是从文件或字符串里来的 */
const OPAQUE = new Set(['eval', 'exec', 'source', '.', 'invoke-expression', 'iex', 'invoke-command', 'icm']) // 模块状态：常量，加载后不改

/** 结束进程、改注册表、动服务 */
// 模块状态：常量，加载后不改
const SYSTEM = new Set([
  'kill',
  'killall',
  'pkill',
  'taskkill',
  'stop-process',
  'spps',
  'reg',
  'sc',
  'stop-service',
  'format',
  'diskpart',
  'mkfs',
]) // 模块状态：常量，加载后不改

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
    reset: (a) => a.some((x) => /^--(hard|merge|keep)$/.test(x)),
    restore: (a) => !a.includes('--staged') || a.includes('--worktree') || a.includes('-W'),
    checkout: (a) => a.includes('--') || a.includes('.') || a.some((x) => /^(-f|--force)$/.test(x)),
    switch: (a) => a.some((x) => /^(-f|--force|--discard-changes)$/.test(x)),
    branch: (a) => a.some((x) => /^(-D|-d|--delete|-f|--force)$/.test(x)),
    tag: (a) => a.some((x) => /^(-d|--delete)$/.test(x)),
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
    integrate: true,
    copy: true,
    merge: true,
    populate: true,
    move: true,
    passwd: true,
    set: (a) => a.some((x) => x.includes('=')),
    ...Object.fromEntries(
      ['client', 'workspace', 'change', 'changelist', 'branch', 'label', 'stream', 'user', 'job', 'group'].map((k) => [
        k,
        (a: string[]) => a.some((x) => /^-(d|f|i)$/.test(x)),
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
  yarn: { publish: true, npm: (a) => a[0] === 'publish' },
  cargo: { publish: true, yank: true },
  dotnet: { nuget: (a) => a[0] === 'push' || a[0] === 'delete' },
  gh: {
    pr: (a) => ['merge', 'close'].includes(a[0] ?? ''),
    repo: (a) => ['delete', 'archive', 'rename'].includes(a[0] ?? ''),
    release: (a) => ['delete', 'create', 'upload', 'edit'].includes(a[0] ?? ''),
    issue: (a) => ['delete', 'close', 'transfer'].includes(a[0] ?? ''),
    secret: true,
    variable: true,
    api: (a) => a.some((x, i) => /^(-X|--method)$/.test(x) && /^(DELETE|PUT|PATCH|POST)$/i.test(a[i + 1] ?? '')),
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
  },
  kubectl: { delete: true, apply: true, replace: true, patch: true, scale: true, drain: true },
}

/** 一个命令字符串里藏着的其他命令：`$( … )`、反引号里的 */
function inner(command: string): string[] {
  const out: string[] = []
  for (const m of command.matchAll(/\$\(([^()]*)\)|`([^`]*)`/g)) out.push(m[1] ?? m[2] ?? '')
  return out.filter((x) => x.trim())
}

/** 一段命令要问的原因 */
function riskyPart(part: string, depth: number): string {
  let words = shellWords(part.trim().replace(/^[({\s]+/, ''))
  for (let guard = 0; guard < 8; guard++) {
    words = words.slice(skipEnv(words))
    const prog = programName(words[0])
    if (!prog) return ''
    if (prog === 'sudo' || prog === 'su' || prog === 'runas') return t('提权运行')
    if (WRAPPERS.has(prog)) {
      // xargs -I {} rm {}：带值的选项认不全，后面哪个词是删除、提权、看不出在跑什么的程序就按它算
      const hidden = words.slice(1).find((w) => {
        const p = programName(w)
        return hasTrait(p, 'delete', 'privileged') || OPAQUE.has(p) || SYSTEM.has(p)
      })
      if (hidden) return riskyPart(hidden, depth)
      // 剥掉包装和它自己的选项（timeout 10s、xargs -n 1），看后面真正跑的程序
      let i = 1
      while (i < words.length && (words[i].startsWith('-') || /^\d+[smhd]?$/.test(words[i]))) i++
      words = words.slice(i)
      continue
    }
    if (hasTrait(prog, 'shell')) {
      // sh -c "…"、cmd /c …、powershell -Command …：把后面那串当命令再看一遍
      const at = words.findIndex((w, i) => i > 0 && /^(-[a-z]*c|\/c|\/k|-command)$/i.test(w))
      if (at < 0) return words.length > 1 && !words[1].startsWith('-') ? '' : t('从输入读命令运行')
      if (depth > 3) return t('看不出在运行什么')
      return riskyCommand(words.slice(at + 1).join(' '), depth + 1)
    }
    if (OPAQUE.has(prog)) return t('看不出在运行什么')
    // ssh 主机 "命令"：远端跑的那串同样要看
    if (prog === 'ssh') {
      const cmd = words
        .slice(1)
        .filter((w, i, a) => !w.startsWith('-') && !(i > 0 && /^-[bcDEeFIiJLlmOopQRSWw]$/.test(a[i - 1])))
      return cmd.length > 1 && depth <= 3 ? riskyCommand(cmd.slice(1).join(' '), depth + 1) : ''
    }
    if (hasTrait(prog, 'delete')) return t('删除文件')
    if (hasTrait(prog, 'privileged') || SYSTEM.has(prog)) return t('改系统或结束进程')
    if (prog === 'find' && words.some((w) => /^-(delete|exec|execdir|ok)$/.test(w))) {
      // find -exec 后面的命令单独看；-delete 直接算删除
      if (words.includes('-delete')) return t('删除文件')
      const at = words.findIndex((w) => /^-(exec|execdir|ok)$/.test(w))
      return riskyCommand(
        words
          .slice(at + 1)
          .join(' ')
          .replace(/[;+]$|\\;$/g, ''),
        depth + 1,
      )
    }
    const subs = RISKY_SUBS[prog]
    if (!subs) return ''
    const rest = words.slice(1)
    const sub =
      prog === 'p4'
        ? p4Subcommand(rest)
        : prog === 'git'
          ? gitSubcommand(rest)
          : rest[0] && { sub: rest[0], args: rest.slice(1) }
    // 子命令前的全局选项认不出：按要问处理
    if (!sub) return rest.length ? t('认不出子命令') : ''
    const rule = subs[sub.sub.toLowerCase()]
    if (!rule) return ''
    return rule === true || rule(sub.args) ? t('{prog} {sub} 做了收不回', { prog, sub: sub.sub }) : ''
  }
  return t('看不出在运行什么')
}

/** 这条命令要不要问：要问时返回原因 */
export function riskyCommand(command: string, depth = 0): string {
  const text = command.trim()
  if (!text) return ''
  // 按引号切（`rg "rm|del"` 是一段）；引号里交给别的程序跑的串由 sh -c、ssh、find -exec 那几处拆出来再看。
  // 带 $( )、反引号切不准时 shellParts 退回不看引号的切法，括号里的命令另外拿出来看
  const parts = [...shellParts(text), ...inner(text).flatMap((x) => shellParts(x))]
  for (const p of parts) {
    const why = riskyPart(p, depth)
    if (why) return why
  }
  return ''
}
