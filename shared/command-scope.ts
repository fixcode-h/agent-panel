/**
 * 一条 shell 命令「真正在跑什么」：守卫和后台命令的用途检查都按它判断，不按命令原文里出现的字样。
 *
 * 以前长命令守卫（server/hooks/guards.ts 的 longDeny）把命令按换行切段后，只要哪一段里有 e2e、test:unit、--watch，
 * 就拦下并让 Agent「改用 run_background」：heredoc 写一份提到 `npm run test:e2e` 的文档、`git commit -m '修复 e2e'`、
 * `grep -rn e2e scripts`、`cat scripts/e2e/x.mjs` 全被拦，Agent 照着提示把写文件、查文件都交给了后台命令
 * （用户 2026-11-05 报「写文件命令怎么也用后台命令了」）。这里统一三件事：
 * - heredoc / PowerShell here-string 的正文是数据，不是命令，切段前去掉；
 * - 每段只看开头的程序名（跳过环境变量赋值、sudo、env、time 这类前缀）；
 * - 几秒就完的「快命令」（读写文件、查找、git 的本地操作）单独列出来：长命令守卫不管它们，后台命令拒收它们。
 */
import type { CommandVerdict } from './command-rules/index.ts'
import { commandSegments } from './hooks/defs.ts'
import { unwrapShell } from './shell-command.ts'
import { inlineScript } from './shell/inline-script.ts'
import { programName, stripHeredocs } from './shell/parse.ts'

/** 按段拆开、去掉 heredoc 正文后的命令段（外壳 cmd /c、bash -lc 这类先剥掉） */
export function runSegments(cmd: string): string[] {
  return commandSegments(stripHeredocs(unwrapShell(cmd)))
}

/** 一段命令前面不算「程序」的部分：环境变量赋值、sudo / env / time / nohup / command 这类转手的前缀 */
const PREFIX = /^(?:[A-Za-z_]\w*=(?:"[^"]*"|'[^']*'|\S*)\s+|(?:sudo|env|time|nohup|command|exec|builtin)\s+)+/

/** 一段命令真正运行的程序名：小写、去掉路径和 .exe / .cmd / .ps1 后缀；PowerShell 的 cmdlet 原样小写 */
export function segHead(seg: string): string {
  const s = seg.trim().replace(PREFIX, '')
  const first = /^"([^"]+)"|^'([^']+)'|^(\S+)/.exec(s)
  const word = first ? (first[1] ?? first[2] ?? first[3]) : ''
  // 程序名怎么取只有一份（shared/shell/parse.ts）；PowerShell 脚本的 .ps1 这里再去掉
  return programName(word).replace(/\.ps1$/, '')
}

/** 段里程序后面的部分（参数），用来区分 `git status` 和 `git clone` 这类同一程序的快慢子命令 */
export const segArgs = (seg: string) =>
  seg
    .trim()
    .replace(PREFIX, '')
    .replace(/^("[^"]+"|'[^']+'|\S+)\s*/, '')

/**
 * 几秒就跑完的命令：读写文件、列目录、查找、文本处理、输出。长命令守卫不拦它们（参数里出现 e2e 不代表在跑 e2e），
 * 后台命令也不收它们（交给后台只会多一轮推送，写文件还绕开了 CLI 自己的编辑工具和面板的改文件守卫）
 */
// 模块状态：常量，加载后不改
const QUICK = new Set([
  // 读写、列文件
  'cat',
  'type',
  'echo',
  'printf',
  'tee',
  'touch',
  'mkdir',
  'md',
  'rmdir',
  'cp',
  'copy',
  'mv',
  'move',
  'ren',
  'rename',
  'rm',
  'del',
  'erase',
  'ln',
  'chmod',
  'chown',
  'ls',
  'dir',
  'tree',
  'pwd',
  'cd',
  'pushd',
  'popd',
  'stat',
  'file',
  'realpath',
  'dirname',
  'basename',
  'readlink',
  'which',
  'where',
  'whoami',
  'hostname',
  'date',
  'true',
  'false',
  ':',
  // 查找和文本处理
  'grep',
  'egrep',
  'fgrep',
  'rg',
  'ag',
  'find',
  'fd',
  'findstr',
  'sed',
  'awk',
  'head',
  'tail',
  'wc',
  'sort',
  'uniq',
  'cut',
  'tr',
  'diff',
  'cmp',
  'comm',
  'jq',
  'xargs',
  'less',
  'more',
  'column',
  'nl',
  'od',
  'xxd',
  'md5sum',
  'sha1sum',
  'sha256sum',
  'base64',
  'test',
  '[',
  // PowerShell 的读写文件、查找
  'set-content',
  'add-content',
  'out-file',
  'new-item',
  'copy-item',
  'move-item',
  'remove-item',
  'rename-item',
  'get-content',
  'get-childitem',
  'get-item',
  'test-path',
  'write-output',
  'write-host',
  'select-string',
  'get-location',
  'set-location',
  'resolve-path',
  'join-path',
  'split-path',
  'gc',
  'gci',
  'sc',
  'ac',
  'ni',
  'cpi',
  'mi',
  'ri',
  'sls',
  // PowerShell 管道里挑、排、数、换格式的，和换目录：自己不花时间，慢的是管道前面那条
  // （用户 2026-12-25 的真实对话：`rg … | Select-Object -First 60` 记成了 select-object 60，下次直接被拦）
  'select-object',
  'select',
  'where-object',
  '?',
  'sort-object',
  'group-object',
  'group',
  'measure-object',
  'measure',
  'compare-object',
  'get-unique',
  'format-table',
  'format-list',
  'ft',
  'fl',
  'out-string',
  'out-null',
  'out-host',
  'convertto-json',
  'convertfrom-json',
  'convertto-csv',
  'convertfrom-csv',
  'import-csv',
  'export-csv',
  'get-date',
  'get-command',
  'gcm',
  'get-itemproperty',
  'push-location',
  'pop-location',
  'chdir',
  'sl',
  'gl',
])

/** git 里可能跑很久的子命令（要联网或者扫大仓库）；其余（status、diff、log、add、commit、checkout……）都算快命令 */
const SLOW_GIT = /^(?:-[cC]\s+\S+\s+)*(?:clone|fetch|pull|push|lfs|submodule|gc|fsck|repack|bisect\s+run|svn|p4)\b/

/**
 * 搜索类：一般几秒就完（长命令守卫不拦），可扫大范围时确实会跑上几分钟，
 * 所以后台命令收它们
 */
const SEARCH = new Set(['grep', 'egrep', 'fgrep', 'rg', 'ag', 'find', 'fd', 'findstr', 'select-string', 'sls', 'xargs']) // 模块状态：常量，加载后不改

/** 这一段是几秒就跑完的快命令 */
export function quickSegment(seg: string): boolean {
  const head = segHead(seg)
  if (!head) return true
  if (head === 'git') return !SLOW_GIT.test(segArgs(seg))
  return QUICK.has(head)
}

/** 写文件的写法：重定向 heredoc / here-string、PowerShell 写文件的 cmdlet、内联脚本里的写文件 API */
const WRITE_FILE = [
  // cat > a.md <<'EOF'、cat <<EOF > a.md、tee a.md <<EOF
  /(?:>>?\s*[^\s&|;<>]+[^\n]*<<-?\s*['"]?\w|<<-?\s*['"]?\w+['"]?[^\n]*>>?\s*[^\s&|;]+|\btee\b[^\n]*<<)/,
  // @' … '@ | Set-Content a.md
  /@['"]\r?\n[\s\S]*?\r?\n['"]@\s*\|\s*(?:set-content|add-content|out-file|sc|ac)\b/i,
  // node -e "fs.writeFileSync(…)"、python -c "open(…, 'w')"
  /\b(?:node|bun|deno|python3?|py)\s+(?:-\w+\s+)*-[ec]\s[\s\S]*(?:writeFile(?:Sync)?|appendFile(?:Sync)?|open\([^)]*['"][wa]b?\+?['"]|write_text|write_bytes)/i,
]

/** 这条命令是在写文件 */
export function writesFile(cmd: string): boolean {
  const s = unwrapShell(cmd)
  return WRITE_FILE.some((re) => re.test(s))
}

/**
 * 交给后台命令的这条命令合不合用途：后台命令只收要跑很久的（编译、测试、打包、安装依赖、下载、开发服务器、监听、等外部结果）。
 * 写文件、几秒就完的快命令拒收并说明该怎么做；合用途返回空串
 */
export function backgroundMisuse(cmd: string): string {
  if (writesFile(cmd))
    return '后台命令不用来写文件：新建、修改文件用你自己（CLI 自带）的编辑 / 写文件工具，面板才能记下改了哪些文件、按规则检查；写好之后要跑的长命令（编译、测试）再交给 run_background。'
  const segs = runSegments(cmd)
  if (segs.length && segs.every((x) => quickSegment(x) && !SEARCH.has(segHead(x))))
    return '后台命令只用于要跑很久的命令（编译、测试、打包、安装依赖、下载、开发服务器、监听）：这条命令几秒就能跑完，直接用你自己（CLI 自带）的命令工具执行；写文件用编辑工具。'
  return ''
}

/**
 * 一定要跑几分钟的编译、打包、装依赖（用户 2026-11-11 要求重新规划哪些命令走后台）：放在前台会撞上命令工具的两分钟超时、
 * 被杀掉还拿不到结果，执行中用户发的消息也要等它。只列「几乎总是很久」的：UE 的编译、打包、命令行编辑器，
 * Visual Studio / CMake 的整体编译，Docker 构建，按锁文件整份安装依赖，Gradle / Maven 打包。
 * npm run build、tsc、cargo build、加一个包的 npm install 这类时长看项目的不在这里（几秒就完的也推到后台只会多一轮），
 * 项目里确实很慢的由用户在长命令守卫的「另外算长命令的命令前缀」里补
 */
// 模块状态：常量，加载后不改
const HEAVY_PROGRAMS = new Set([
  // UE：RunUAT（打包、Cook）、UBT、命令行编辑器（Commandlet、自动化测试）；Engine/Build/BatchFiles/Build.bat 在下面单独认
  'runuat',
  'unrealbuildtool',
  'ubt',
  'unrealeditor-cmd',
  'ue4editor-cmd',
  // Visual Studio 的整体编译
  'msbuild',
  'devenv',
])

/** 同一程序里慢的那几种用法（看参数）：整份装依赖只认不带包名的 install / ci，npm install foo 只加一个包不算 */
const WHOLE_INSTALL = /^(?:ci|i|install)(?:\s+-\S+)*\s*$/
const HEAVY_ARGS: Record<string, RegExp> = {
  cmake: /^--build\b/,
  docker: /^(?:compose\s+)?(?:build|pull)\b/,
  'docker-compose': /^(?:build|pull)\b/,
  npm: WHOLE_INSTALL,
  pnpm: WHOLE_INSTALL,
  bun: WHOLE_INSTALL,
  yarn: /^(?:install)?(?:\s+-\S+)*\s*$/,
  pip: /^install\s+(?:.*\s)?-r\s/,
  pip3: /^install\s+(?:.*\s)?-r\s/,
  python: /^-m\s+pip\s+install\s+(?:.*\s)?-r\s/,
  python3: /^-m\s+pip\s+install\s+(?:.*\s)?-r\s/,
  poetry: /^install\b/,
  bundle: /^install\b/,
  gradle: /(?:^|\s)(?:build|assemble\w*|bundle\w*)\b/,
  gradlew: /(?:^|\s)(?:build|assemble\w*|bundle\w*)\b/,
  mvn: /(?:^|\s)(?:package|install|verify)\b/,
  mvnw: /(?:^|\s)(?:package|install|verify)\b/,
}

/** 这一段是一定要跑几分钟的编译、打包、装依赖；按段开头真正运行的程序判断（PowerShell 的 & "路径" 调用先剥掉 &） */
export function heavySegment(seg: string): boolean {
  const s = seg.trim().replace(/^&\s*/, '')
  // 拆段时带引号的路径可能只剩后半个引号（G:/…/Build.bat" 参数），先去掉再去后缀
  const head = segHead(s)
    .replace(/["']+$/, '')
    .replace(/\.(?:exe|cmd|bat|ps1|sh|command|com)$/, '')
  if (HEAVY_PROGRAMS.has(head)) return true
  // UE 的 Build.bat 名字太普通：只认 Engine/Build/BatchFiles 下的那个
  if (head === 'build' && /batchfiles[\\/]+build/i.test(s)) return true
  const args = HEAVY_ARGS[head]
  return !!args && args.test(segArgs(s))
}

/**
 * 不带筛选跑整套测试的写法（ADR 0103）：跑多久看项目，但默认交给面板跑——面板跑也是等到结果才返回，
 * 快的只是换个地方跑，慢的不会撞上命令工具的超时，输出还是提炼过的。点名跑某个文件、某条用例的不算
 */
const NO_ARGS = /^(?:-\S+\s*)*$/
const WHOLE_SUITE: Record<string, RegExp> = {
  npm: /^(?:t|test|run\s+test)(?:\s+-\S+)*\s*$/,
  pnpm: /^(?:t|test|run\s+test)(?:\s+-\S+)*\s*$/,
  yarn: /^(?:run\s+)?test(?:\s+-\S+)*\s*$/,
  bun: /^(?:test|run\s+test)(?:\s+-\S+)*\s*$/,
  dotnet: /^test\b/,
  cargo: /^test(?:\s+-\S+)*\s*$/,
  go: /^test\s+(?:.*\s)?\.\/\.\.\./,
  pytest: NO_ARGS,
  python: /^-m\s+(?:pytest|unittest)(?:\s+-\S+)*\s*$/,
  python3: /^-m\s+(?:pytest|unittest)(?:\s+-\S+)*\s*$/,
  gradle: /(?:^|\s)(?:test|check)\b/,
  gradlew: /(?:^|\s)(?:test|check)\b/,
  mvn: /(?:^|\s)test\b/,
  mvnw: /(?:^|\s)test\b/,
  ctest: /^/,
}

/** 这一段是不带筛选跑整套测试 */
export function wholeSuiteSegment(seg: string): boolean {
  const s = seg.trim().replace(/^&\s*/, '')
  const head = segHead(s)
    .replace(/["']+$/, '')
    .replace(/\.(?:exe|cmd|bat|ps1|sh)$/, '')
  const args = WHOLE_SUITE[head]
  return !!args && args.test(segArgs(s))
}

/** 不会自己结束的命令（开发服务器、监听）：放在前台会一直挡着对话，交给后台时按常驻服务（service）跑 */
const ENDLESS = [
  /^(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?(?:dev|start|serve|watch)\b/,
  /^(?:npx\s+)?vite(?:\s+(?!build\b|preview\b)\S|$)/,
  /^(?:npx\s+)?(?:nodemon|http-server|live-server)\b/,
  /\s--watch\b/,
  /^(?:npx\s+)?tsc\b.*\s-w\b/,
]

/** 这一段是不会自己结束的命令：快命令（参数里写着 --watch 的 grep、git commit）不算 */
export const endlessSegment = (seg: string) => !quickSegment(seg) && ENDLESS.some((re) => re.test(seg))

/** 整条命令里有不会自己结束的那一段 */
export const endlessCommand = (cmd: string) => runSegments(cmd).some(endlessSegment)

// 模块状态：常量，加载后不改
const SHELL_WORDS = new Set([
  'function',
  'if',
  'then',
  'else',
  'elif',
  'fi',
  'for',
  'while',
  'until',
  'do',
  'done',
  'case',
  'esac',
  // PowerShell 的关键字和转手执行脚本块的：慢不慢看里面那条
  'foreach',
  'foreach-object',
  'switch',
  'try',
  'catch',
  'finally',
  'param',
  'return',
  'exit',
  'throw',
])

/**
 * 按实测用时归档用的命令「名字」：程序名加前两个不是选项的参数（`npm run build`、`cargo build`、`node scripts/x.mjs`），
 * 选项、重定向和更后面的参数不算，路径的反斜杠统一成 /。同一个名字下次再跑，按上次的用时判断该不该放后台
 * （server/command-rules/store.ts）。快命令（读写文件、查找、git 本地操作）和现写的脚本（`python - <<EOF`、`node -e`）没有名字，不记
 */
export function commandKey(seg: string): string {
  // 子 shell 的括号拆段后留在头尾：`( cd web && make dist )` 记成 make dist
  const bare = seg
    .trim()
    .replace(/^&\s*/, '')
    .replace(/^\(\s*/, '')
    .replace(/\s*\)$/, '')
  if (quickSegment(bare)) return ''
  const s = bare.replace(PREFIX, '')
  // 不像程序名的开头（子 shell 的括号、function / if 这类关键字）不记：弱模型实跑里记出过 `(`、`function taskchanges 30` 这种键
  const head = segHead(s)
  if (!/^[a-z0-9_][\w.+-]*$/.test(head) || SHELL_WORDS.has(head)) return ''
  const args = segArgs(s)
  if (inlineScript(head, args)) return ''
  const words = args
    .split(/\s+/)
    .filter((w) => w && !/^[-/]{1,2}\w/.test(w) && !/^\d*[<>|&]/.test(w))
    .slice(0, 2)
  return [head, ...words].join(' ').replace(/["']/g, '').replace(/\\/g, '/').toLowerCase().slice(0, 120)
}

/**
 * 一段命令该在哪跑（后台命令重新设计，2026-11-12）：前台长命令守卫（server/hooks/guards.ts 的 longDeny）按它决定拦不拦、
 * 说什么，后台命令的用途检查（backgroundMisuse）也按同一套快命令清单。判定只留这一处，提示词的说法跟着它：
 * - quick：几秒就完，前台跑；交给后台拒收
 * - service：不会自己结束（开发服务器、监听），后台按常驻服务跑
 * - heavy：一定要跑几分钟的编译、打包、整份装依赖
 * - suite：完整测试（不带筛选的 npm test、dotnet test、pytest 这类）、e2e、界面检查，或用户在守卫设置里补的前缀
 * - slow：这个项目的规则说交给面板跑：用户在项目设置里定的，或面板学到的（多数时候超过一分钟、输出过长，shared/command-rules/）
 * - other：时长看项目，先前台跑，跑慢了下次自动归进 slow
 */
export type SegmentKind = 'quick' | 'service' | 'heavy' | 'suite' | 'slow' | 'other'

export function classifySegment(
  seg: string,
  o: { extra?: string[]; suite?: RegExp; rule?: (seg: string) => CommandVerdict | undefined } = {},
): { kind: SegmentKind; ms?: number; rule?: CommandVerdict } {
  if (quickSegment(seg)) return { kind: 'quick' }
  if (endlessSegment(seg)) return { kind: 'service' }
  // 这个项目的规则（shared/command-rules/）：用户定了「总是前台」的排在固定分类表前面，编译、整套测试也不拦
  const rule = o.rule?.(seg)
  if (rule?.where === 'fg' && rule.by === 'pin') return { kind: 'other', rule }
  if (heavySegment(seg)) return { kind: 'heavy' }
  if (rule?.where === 'panel') return { kind: 'slow', ms: rule.ms, rule }
  if (o.suite?.test(seg) || wholeSuiteSegment(seg) || (o.extra ?? []).some((x) => seg.startsWith(x)))
    return { kind: 'suite' }
  return { kind: 'other' }
}
