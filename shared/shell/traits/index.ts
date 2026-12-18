/**
 * 命令特征注册表（重构设计 2026-12-18 第 4.2 节）：一个程序「是什么性质」只在这里登记一次。
 * 以前解释器名单有两份（知识捕获、自建工具匹配，互相不一样），删除命令一份在文档守卫里、另一份在放行规则里（还漏了 Remove-Item），
 * 改一处忘一处。用的地方只问 hasTrait(程序名, 特征)，程序名先过 ../parse.ts 的 programName（小写、去目录和 .exe）。
 * 新加一种特征：这里加一条登记，写清楚它回答的是什么问题；只读命令要看子命令和参数，规则在 ../read-only.ts
 */

export type CommandTrait = 'script' | 'shell' | 'handoff' | 'delete' | 'privileged' | 'dump' | 'subcommands'

interface TraitDef {
  /** 这个特征回答什么问题（给改名单的人看） */
  what: string
  programs: ReadonlySet<string>
}

// 模块状态：常量，加载后不改
const TRAITS: Record<CommandTrait, TraitDef> = {
  script: {
    what: '跑脚本文件的解释器：真正干什么看它后面那个脚本，不看程序名',
    programs: new Set([
      'node',
      'python',
      'python3',
      'py',
      'deno',
      'bun',
      'tsx',
      'ts-node',
      'ruby',
      'perl',
      'php',
      'lua',
      'luajit',
    ]),
  },
  shell: {
    what: '命令解释器和转手启动的：后面整串是另一条命令',
    programs: new Set(['sh', 'bash', 'zsh', 'pwsh', 'powershell', 'cmd', 'call', 'start']),
  },
  handoff: {
    what: '把活交给后面的命令或输入里的命令（xargs、eval、env…）：按它自己的名字判断不出在做什么',
    programs: new Set(['eval', 'exec', 'source', '.', 'xargs', 'env', 'timeout', 'watch', 'nohup', 'time']),
  },
  delete: {
    what: '删文件、删目录',
    programs: new Set(['rm', 'rmdir', 'del', 'erase', 'rd', 'remove-item', 'ri', 'unlink', 'trash']),
  },
  privileged: {
    what: '提权、改权限、动磁盘和关机：再常用也每次都让人看一眼',
    programs: new Set(['sudo', 'su', 'dd', 'mkfs', 'chmod', 'chown', 'shutdown', 'reboot']),
  },
  dump: {
    what: '整份打印文件内容',
    programs: new Set(['cat', 'type', 'get-content', 'gc']),
  },
  subcommands: {
    what: '子命令之间差别很大的工具（git status 和 git push 不是一回事）：要带上子命令一起看',
    programs: new Set([
      'git',
      'npm',
      'pnpm',
      'yarn',
      'npx',
      'bun',
      'cargo',
      'go',
      'docker',
      'kubectl',
      'pip',
      'uv',
      'dotnet',
      'gradle',
      'mvn',
      // p4 describe 和 p4 submit / obliterate 差得太远，不能按程序名一起看
      'p4',
      'svn',
    ]),
  },
}

/** 这个程序有没有这种特征（任意一种命中就算） */
export const hasTrait = (program: string, ...traits: CommandTrait[]): boolean =>
  traits.some((x) => TRAITS[x].programs.has(program))

/** 这个程序登记了哪些特征 */
export const traitsOf = (program: string): CommandTrait[] =>
  (Object.keys(TRAITS) as CommandTrait[]).filter((x) => TRAITS[x].programs.has(program))
