/**
 * 带子命令的工具：跳过子命令前面的全局选项（`git -C 目录 status`、`p4 -c 工作区 opened`、`npm --prefix x publish`），
 * 认出真正的子命令。只此一份：授权卡（./risky.ts）、推送和危险命令守卫（server/hooks/）、只读判断（./read-only.ts）都用它，
 * 以前守卫和授权各跳各的，`git --no-pager push` 一处认得、另一处认不得
 */

export interface Sub {
  sub: string
  /** 子命令后面的参数 */
  args: string[]
  /** 子命令前面的全局选项和它的值（没有值的为空串） */
  globals: [string, string][]
}

const words = (s: string) => new Set(s.split(' '))

/** 带一个值的全局选项（`--x=值` 写在一起的不用列）；没列到的选项都按不带值算 */
// 模块状态：常量，加载后不改
const VALUE_OPTIONS: Record<string, ReadonlySet<string>> = {
  git: words('-C -c --git-dir --work-tree --namespace --super-prefix --config-env --attr-source'),
  p4: words('-c -p -u -d -H -C -Q -z -r -L -P -x -b -F -E -v --field'),
  svn: words('--username --password --config-dir --config-option'),
  npm: words('-C -w --prefix --workspace --registry --userconfig --loglevel --cache --tag --otp --access'),
  pnpm: words('-C -F --dir --filter --registry --loglevel --reporter --config --tag --otp --access'),
  yarn: words('--cwd --registry --use-yarnrc --cache-folder --mutex'),
  cargo: words('-C -Z --config --color --manifest-path'),
  gh: words('-R --repo --hostname'),
  docker: words('-H -c -l --host --context --config --log-level --tlscacert --tlscert --tlskey'),
  'docker-compose': words(
    '-f -p --file --project-name --profile --env-file --project-directory --progress --parallel --ansi --context -H --host',
  ),
  kubectl: words(
    '-n -s -v --namespace --context --cluster --kubeconfig --user --server --token --as --as-group --request-timeout --cache-dir --certificate-authority --client-certificate --client-key --tls-server-name',
  ),
  dotnet: new Set(),
}

/** 这个程序是带子命令的工具时，认出它的子命令；没有子命令（`git --version`）返回空的 sub */
export function subcommandOf(prog: string, args: readonly string[]): Sub | undefined {
  const values = Object.hasOwn(VALUE_OPTIONS, prog) ? VALUE_OPTIONS[prog] : undefined
  if (!values) return undefined
  const globals: Sub['globals'] = []
  let i = 0
  // cargo 的 `+nightly` 也写在子命令前面
  while (i < args.length && (/^-/.test(args[i]) || (prog === 'cargo' && args[i].startsWith('+')))) {
    const a = args[i++]
    const eq = a.startsWith('--') ? a.indexOf('=') : -1
    if (eq > 0) globals.push([a.slice(0, eq), a.slice(eq + 1)])
    else globals.push([a, values.has(a) ? (args[i++] ?? '') : ''])
  }
  return { sub: (args[i] ?? '').toLowerCase(), args: args.slice(i + 1), globals }
}

/**
 * `git -c 键=值` 里能换一个程序去跑的键：别名、分页器、编辑器、外部比较、钩子目录、ssh、凭据助手这类。
 * 其余的（core.quotepath、user.name、color.ui……）只改输出和参数，不影响子命令做的事
 */
const GIT_EXEC_KEY =
  /^(alias\..+|pager\..+|core\.(pager|editor|sshcommand|fsmonitor|hookspath|askpass|gitproxy)|sequence\.editor|interactive\.difffilter|diff\.(external|.+\.(command|textconv))|(difftool|mergetool|man|browser)\..+\.cmd|merge\..+\.driver|filter\..+\.(clean|smudge|process)|credential(\..+)?\.helper|gpg(\..+)?\.program|remote\..+\.(uploadpack|receivepack|vcs)|uploadpack\.packobjectshook|submodule\..+\.update|trailer\..+\.(command|cmd)|sendemail\..*cmd|include(if\..+)?\.path|init\.templatedir|protocol\.(ext\.)?allow)$/i

/** 关掉这一项，或者换成什么也不做的程序：`credential.helper=`、`core.fsmonitor=false`、`core.pager=cat`、`core.editor=true` */
const GIT_NOOP_VALUE = /^(|true|false|cat|:|\/dev\/null)$/

/** 这次 git 用 `-c` / `--config-env` 设了哪个会去执行别的程序的键（没有为空） */
export const gitExecKey = (s: Sub): string => {
  for (const [k, v] of s.globals) {
    if (k !== '-c' && k !== '--config-env') continue
    const key = v.split('=')[0]
    if (GIT_EXEC_KEY.test(key) && !(k === '-c' && GIT_NOOP_VALUE.test(v.slice(key.length + 1)))) return key
  }
  return ''
}

/** git 别名里直接写的 shell 命令（`-c alias.x='!rm -rf y'`） */
export const gitAliasShell = (s: Sub): string[] =>
  s.globals.flatMap(([k, v]) => {
    const m = k === '-c' ? /^alias\.[^=]+=\s*!([\s\S]+)$/i.exec(v) : null
    return m ? [m[1]] : []
  })

/**
 * 常见的文件扩展名：`git checkout 某个词` 只有认得出是文件时才算还原文件。用名单不用「点后面有字母」，
 * `release/5.4.x`、`user/fix.login` 这种分支名里也有点
 */
const FILE_EXT = new RegExp(
  `[^.]\\.(${[
    'tsx? jsx? [mc]js json[c5]? mdx? txt luac? pyi? rb go rs java kts? swift [ch] cc cpp cxx hh hpp hxx inl cs mm? php pl',
    'sh bash zsh ps1 psm1 bat cmd sql html? css scss sass less vue svelte xml ya?ml toml ini cfg conf env properties lock',
    'csv tsv xls[xm]? docx? pptx? pdf png jpe?g gif webp svg ico bmp tga psd dds exr hdr fbx obj blend wav mp3 ogg mp4 mov',
    'ttf otf woff2? uasset umap uproject uplugin us[fh] sln vcxproj csproj props targets gradle cmake mk proto graphql ipynb',
    'map snap log patch diff dll exe so dylib lib bin dat pak db sqlite zip gz tar 7z',
  ]
    .join(' ')
    .replaceAll(' ', '|')})$`,
  'i',
)

/** 像文件路径的一个词：`/` 结尾、`./`、`../` 开头、带通配、点开头的文件名、或者有文件扩展名（`src/a.ts`、`a.lua`） */
const looksLikePath = (a: string) =>
  /^\.{1,2}([\\/]|$)|[\\/]$|[*?]|^:[(/!^]|\\|(^|\/)\.[a-z][^/]*$/i.test(a) || FILE_EXT.test(a)

/** 把没提交的改动整个文件丢掉的 git 命令：checkout 文件、restore（只取消暂存的 --staged / -S 不动文件） */
export function gitRestores({ sub, args }: Sub): boolean {
  if (sub === 'checkout') return args.some((a) => /^(-f|--force)$/.test(a)) || checkoutRestores(args)
  if (sub !== 'restore') return false
  return !args.some((a) => /^(--staged|-S)$/.test(a)) || args.some((a) => /^(--worktree|-\w*W\w*)$/.test(a))
}

/**
 * git checkout 是不是在还原文件（没提交的改动就没了）。只写一个词时分不清是分支还是文件：
 * 像路径的才算，`git checkout feature/x` 这种切分支不算（用户很烦切分支也弹卡）
 */
function checkoutRestores(args: readonly string[]): boolean {
  // 解冲突时选一边（`git checkout --theirs a.uasset`）：冲突里的文件本来就要二选一，搬改动时一次要选好多个，不问
  if (args.some((a) => /^--(ours|theirs)$/.test(a))) return false
  if (args.includes('--')) return args.indexOf('--') < args.length - 1
  if (args.some((a) => /^(-b|-B|-t|--track|--orphan|--detach|-d|--guess|--no-guess)$|^--track=/.test(a))) return false
  if (args.some((a) => /^(-p|--patch|--pathspec-from-file)/.test(a))) return true
  const pos = args.filter((a) => !a.startsWith('-'))
  // 两个以上：`git checkout <版本> <文件…>` 或 `git checkout <文件> <文件>`，都是还原文件
  return pos.length > 1 || pos.some(looksLikePath)
}
