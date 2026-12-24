import { fmtDuration } from '../../shared/duration.ts'
import { designEditDeny } from '../../shared/design-child/index.ts'
import path from 'node:path'
import { statSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import type { Project, Task } from '../../shared/schema.ts'
import { FULL_SUITE_COMMAND } from '../../shared/schema.ts'
import type { HookFacts } from '../../shared/hooks/index.ts'
import { globMatch } from '../../shared/hooks/defs.ts'
import { pluginTestSteps } from '../../shared/plugins/contrib.ts'
import { classifySegment, runSegments } from '../../shared/command-scope.ts'
import { commandsOf, type ShellCommand } from '../../shared/shell/commands.ts'
import { pushes } from '../../shared/shell/risky.ts'
import { gitRestores } from '../../shared/shell/subcommands.ts'
import type { CommandVerdict } from '../../shared/command-rules/index.ts'
import { isUeAutomationCommand, isUeBuildCommand } from '../../shared/test-steps.ts'
import {
  checkSearchCommand,
  searchSpecDenyText,
  softOnly,
  type Scope,
  type SegViolation,
} from '../../shared/search-spec/index.ts'
import { searchExcludeOf } from '../../shared/search-exclude.ts'
import { latestDiagnosis } from '../../shared/bug/diagnosis.ts'
import { outOfPlan, cleaning, editScope, revOf } from '../../shared/bug/phase.ts'
import { inPlaceBugClosed } from '../../shared/bug/in-place.ts'
import { reopenedAfterCancel, reopenInfo } from '../../shared/bug/reopen.ts'
import { chatDeny } from '../../shared/bug/chat.ts'
import { openProbe, probeFiles } from '../../shared/bug/probe.ts'
import { ASK_PUSH } from '../../shared/push-auth.ts'
import { BG_LOG_DIR, DATA_DIR, HANDOFF_DIR } from '../store.ts'
import { CLIS } from '../../shared/clis.ts'
import { SKILL_TARGET } from '../../shared/deploy.ts'
import { expandHome } from '../cli/extras.ts'
import { SECRET_RES } from '../secrets/patterns.ts'
import { scratchPath } from '../exec/file-events.ts'
import { pushAnswer } from '../../shared/grants/store.ts'

/**
 * 内置的工具前守卫（ADR 0049 第四期）：把只写在提示词里、或者要等收尾才查的规则，在工具执行前就拦下来。
 * 每个守卫只看结构化的事实（工具类别、命令、文件路径、任务和项目的状态），不读模型回复的文字；
 * 拦住时返回交给模型的原因（发给 Agent 的提示词，不翻译），放行返回空串。纯函数，单测直接调用
 */
export interface GuardCtx {
  task: Pick<Task, 'id' | 'parentTaskId' | 'projectId' | 'bug' | 'grants' | 'worktree' | 'testSteps'> &
    Partial<Pick<Task, 'messages' | 'child'>>
  project:
    | (Pick<Project, 'path' | 'gitPolicy' | 'testSteps'> & Partial<Pick<Project, 'pluginStepsOff' | 'searchExclude'>>)
    | null
  cwd: string
  /** 子任务、工作流节点这类辅助调用（不是对话本身） */
  helper: boolean
  /** 这一轮能用面板的后台命令（run_background） */
  canBackground: boolean
  /** 这个守卫在设置里配的参数（列表一行一项） */
  list: (key: string) => string[]
  /** 这一段命令在这个项目里按规则在哪跑：用户定的或面板学到的（server/command-rules/store.ts） */
  commandRule?: (seg: string) => CommandVerdict | undefined
}

const inside = (dir: string, p: string) => {
  const r = path.relative(path.resolve(dir), path.resolve(p))
  return r === '' || (!r.startsWith('..') && !path.isAbsolute(r))
}
// heredoc / here-string 的正文是要写进文件的内容，不是命令：去掉再拆段（command-scope.ts）。只有要按段原文比的守卫用它
const segs = (facts: HookFacts) =>
  facts.tool?.kind === 'shell' ? runSegments(String(facts.tool.input.command ?? '')) : []
/** 这次命令实际会跑的程序（shared/shell/commands.ts）：循环、括号、引号里转手执行的都在里面 */
export const shellCommands = (facts: HookFacts): ShellCommand[] =>
  facts.tool?.kind === 'shell' ? commandsOf(String(facts.tool.input.command ?? '')) : []
const editPaths = (facts: HookFacts) =>
  facts.tool?.kind === 'edit' ? (facts.tool.paths.length ? facts.tool.paths : [facts.tool.path]).filter(Boolean) : []
/** 子对话在自己的独立分支（worktree）里 */
export const inWorktree = (c: GuardCtx) => !!c.task.parentTaskId && c.task.worktree?.state === 'active'

/**
 * 推送授权：项目设置「第一次推送时问一次」时，没在授权卡上同意过就推，以前只靠提示词让它先调 ask_push；
 * 「不推送」和子对话的独立分支虽然有 git 配置兜底（server/exec/no-push.ts），报错是看不懂的协议错误，模型会换着法子再推。
 * 这里在执行前给出明确的原因
 */
export function pushDeny(c: GuardCtx, facts: HookFacts): string {
  if (!c.task.projectId || !c.project || !shellCommands(facts).some(pushes)) return ''
  if (c.task.parentTaskId || c.helper)
    return '【面板】推送和合并主干只由项目里的父对话做：你把改动交回（子对话调用 submit_merge，子任务写进结果），不要 push、不要合并 PR。'
  if (c.project.gitPolicy === 'deny')
    return '【面板】项目设置是「不推送，只做本地提交」：不要 push、不建 PR、不合并主干。用户在对话里明确要求这一次推送时，按下面说的请用户放行；要以后都推送，请用户到项目设置把「推送到远端」改掉。'
  if (pushAnswer(c.task) === 'denied')
    return `【面板】这个对话里用户拒绝过推送：不要推。用户之后明确要求推送时，先调用 ${ASK_PUSH} 请他在授权卡上确认。`
  if (c.project.gitPolicy !== 'allow' && pushAnswer(c.task) !== 'allowed')
    return `【面板】还没拿到推送授权：先调用面板工具 ${ASK_PUSH} 请用户授权（面板会弹出「允许 / 拒绝」卡片），同意后再推。不要用提问工具问。`
  return ''
}

/**
 * Bug 先诊断：父对话派来的 Bug 要先交诊断、用户确认方案才能改。以前只在 submit_merge 时查（diagnosisGate），
 * 模型常常已经改了一大堆再被打回。这里在改文件前查：还没确认就改、改到方案以外的文件都拒绝（测试文件这类不限）
 */
export function bugDeny(c: GuardCtx, facts: HookFacts): string {
  // 普通对话里就地查的 Bug 结束了：对话照常用，不再按诊断阶段拦（shared/bug/in-place.ts）
  if (c.task.bug?.kind !== 'report' || inPlaceBugClosed(c.task)) return ''
  // 取消修复后删临时日志：要一处一处删，不整文件还原（实跑时它用 git checkout -- 文件 还原，
  // 共用目录里会把文件里别的改动一起冲掉，用户 2026-11-10 定由 Agent 删、连空行一起删）
  if (cleaning(latestDiagnosis(c.task)) && shellCommands(facts).some(wholeFileRevert))
    return '【面板】这一步要用改文件工具一处一处删临时日志（连加日志时带进来的空行），不整文件还原：文件里可能还有别的改动。'
  // 面板给的临时目录、数据目录里的文件（编译脚本、日志副本）不是项目代码，不按方案拦（file-events.ts 也不记成改动）
  const raw = editPaths(facts)
  const files = raw.filter((p) => !scratchPath(path.resolve(c.cwd, p), c.cwd)).map((p) => rel(c.cwd, p) || p)
  // 插件的改文件类工具算不出要改哪些文件时没有路径：方案没确认前照样不许改，确认后没法按文件核对，放行
  const unknown = facts.tool?.kind === 'edit' && !raw.length
  if (!files.length && !unknown) return ''
  // 补排查窗口开着（用户点了「补排查」或「撤掉」）：这一轮放行改文件，改了什么由面板这一轮结束后按快照逐行核对
  // （shared/bug/probe.ts），不在这里按文件拦：加在哪本来就可以由它定
  if (openProbe(c.task.bug)) return ''
  // 按阶段算能改哪些文件（bug-phase.ts）：同意加日志只放行日志计划里的文件，确认方案后放行方案里的文件和加过日志的文件
  const scope = editScope(
    c.task.bug?.diagnoses ?? [],
    reopenedAfterCancel(c.task) ? reopenInfo : undefined,
    probeFiles(c.task.bug),
  )
  // 报告在等确认、用户却在那之后直接在对话里说了话：告诉它把对话里定下的交回报告（shared/bug/chat.ts），不让它只能绕过拦截
  if ('deny' in scope) return `【面板】${chatDeny(c.task, scope.deny)}`
  if (unknown) return ''
  const extra = outOfPlan(files, scope.files)
  if (extra.length) {
    const d = latestDiagnosis(c.task)
    return `【面板】${extra.join('、')} 不在用户同意的范围（第 ${d ? revOf(d) : ''} 版）里：确实要改，先重新交报告写明为什么，等用户确认。`
  }
  return ''
}

/**
 * 方案子对话（ADR 0095）：文档定稿确认之前不改项目文件，写文档时只写定稿列出的文件。
 * 面板临时目录、数据目录里的文件不算项目文件（和 bugDeny 一样先排除）
 */
export function designDeny(c: GuardCtx, facts: HookFacts): string {
  if (!c.task.child?.design || c.helper) return ''
  const files = editPaths(facts)
    .filter((p) => !scratchPath(path.resolve(c.cwd, p), c.cwd))
    .map((p) => rel(c.cwd, p) || p)
  const why = designEditDeny(c.task, files)
  return why ? `【面板】${why}` : ''
}

/** 整文件还原的命令：git checkout -- 文件、git restore 文件、p4 revert、svn revert */
const wholeFileRevert = (x: ShellCommand) =>
  !!x.sub && (x.prog === 'git' ? gitRestores(x.sub) : /^(p4|svn)$/.test(x.prog) && x.sub.sub === 'revert')

const rel = (cwd: string, p: string) => {
  const r = path.relative(cwd, path.resolve(cwd, p))
  return r.startsWith('..') || path.isAbsolute(r) ? '' : r.replace(/\\/g, '/')
}

/**
 * 长命令转后台：完整测试、端到端、界面检查、开发服务器、UE 编译打包和整份装依赖（command-scope.ts 的 heavySegment）放在前台跑，用户执行中发来的消息要等它跑完才处理，
 * 对话看起来就是卡住（用户 2026-10-27 纠正过，docs/lessons/tooling.md）。这一轮有 run_background 时拒绝并说明用它。
 * 以前按段里的字样匹配，写文件的 heredoc 正文、commit 说明、grep 的参数里有 e2e 也被拦下、让它改用后台命令，
 * 结果写文件、查文件都跑去了后台（用户 2026-11-05 报）：现在只看段开头真正运行的程序
 */
export function longDeny(c: GuardCtx, facts: HookFacts): string {
  if (!c.canBackground) return ''
  const extra = c.list('extra').filter(Boolean)
  const slow = slowStep(c, facts)
  if (slow)
    return `【面板】${slow.command.slice(0, 80)} 是项目测试步骤「${slow.name}」（要编译、跑得久），放在前台会撞上命令的超时、整段输出也会进上下文：用面板工具 run_background 交给面板跑（带上计划步骤），工具等到跑完再返回，只给错误、警告和结尾，完整日志存文件。`
  for (const s of segs(facts)) {
    // 只看真正在跑的程序：cat、grep、git commit 这类快命令的参数里出现 e2e、--watch 不算；判定统一在 command-scope.ts 的 classifySegment
    const k = classifySegment(s, { extra, suite: FULL_SUITE_COMMAND, rule: c.commandRule })
    const head = `【面板】${s.slice(0, 80)}`
    const hand = '用面板工具 run_background 交给面板跑（带上计划步骤）：工具等到跑完再返回，只给错误、警告和结尾。'
    if (k.kind === 'service')
      return `${head} 不会自己结束，放在前台会一直挡着对话：用面板工具 run_background 在后台跑（service 设为 true），用 check_background 看它的输出确认起来了。`
    // UE 编译交给 run_background 时面板按编译目录占位排队（子对话的转成向父对话的申请），说法要和后台那边一致
    if (k.kind === 'heavy' && isUeBuildCommand(s))
      return `${head} 是 UE 编译，放在前台会撞上命令的超时被杀掉、整份日志也会进上下文：${hand}面板会按编译目录占位排队（子对话交来的会转成向父对话的编译申请），不用另找别的路。`
    if (k.kind === 'heavy')
      return `${head} 是要跑几分钟的编译、打包或装依赖，放在前台会撞上命令的超时被杀掉、也挡着对话：${hand}`
    if (k.kind === 'slow' && k.rule?.by === 'pin') return `${head} 在项目设置里定了交给面板跑：${hand}`
    if (k.kind === 'slow' && k.rule?.why === 'noisy')
      return `${head} 在这个项目里输出很长，放在前台整段输出都会进上下文：${hand}`
    if (k.kind === 'slow')
      return `${head} 在这个项目里跑过 ${fmtDuration(k.ms ?? 0)}，放在前台会挡着对话、还可能撞上命令的超时被杀掉：${hand}`
    if (k.kind === 'suite') return `${head} 是要跑很久的完整检查：${hand}`
  }
  return ''
}

/**
 * 项目测试步骤里慢的那些（工作包 I：编译命令默认进长命令守卫）：标了「合并时编译」或超时设到 3 分钟以上、
 * 又没标「小改动也跑」的步骤，是项目自己说了要编译、跑得久的命令。命令原文出现在这次命令里就算
 */
function slowStep(c: GuardCtx, facts: HookFacts) {
  if (facts.tool?.kind !== 'shell') return undefined
  const norm = (x: string) => x.replace(/\s+/g, ' ').trim()
  const cmd = norm(String(facts.tool.input.command ?? ''))
  const steps = c.project?.testSteps.length ? c.project.testSteps : c.task.testSteps
  return steps.find(
    (x) =>
      x.enabled && !x.quick && (x.merge || x.timeoutSec >= 180) && x.command.trim() && cmd.includes(norm(x.command)),
  )
}

/** 这条命令里不合搜索规范的地方：退回（searchSpecDeny）和事后提醒（searchHidErrors）按同一份判断 */
function searchIssues(c: GuardCtx, facts: HookFacts): SegViolation[] {
  if (facts.tool?.kind !== 'shell') return []
  const cmd = String(facts.tool.input.command ?? '')
  const root = c.project?.path || c.cwd
  return checkSearchCommand(cmd, {
    cwd: c.cwd,
    excludes: searchExcludeOf(c.project ?? undefined),
    resolve: resolveSearchPath,
    scopeOf: (abs) => searchScope(abs, root),
  })
}

/**
 * 搜索规范（用户 2026-11-27 定：不按面板规范写的搜索全部直接退回，并告诉怎么写）：规范正文和检查规则在 shared/search-spec/，
 * 这里只按真实目录判断起点落在哪。以前的「全项目 grep -r 转后台」「rg -r 拦一下」都并进了规范的规则里
 */
export function searchSpecDeny(c: GuardCtx, facts: HookFacts): string {
  const v = searchIssues(c, facts)
  // 只差 2>/dev/null：为它退回一次就多一次请求，不值得；照跑，工具后提醒一句（tool-after-hints.ts 的 hideErrorsHint）
  return v.length && !softOnly(v) ? searchSpecDenyText(v) : ''
}

/** 刚跑完的这条命令是上面放行的那种：搜索只差 2>/dev/null */
export const searchHidErrors = (c: GuardCtx, facts: HookFacts): boolean => softOnly(searchIssues(c, facts))

/** 按哪种系统算路径：默认是本机；危险命令守卫的单测用它在 Linux 上测 Windows 的路径 */
export interface PathOs {
  home: string
  path: typeof path.posix
}
export const here = (): PathOs => ({ home: homedir(), path })

/** 命令里的路径换成绝对路径：~ 是用户目录；Windows 上 Git Bash 的 /g/x、WSL 的 /mnt/g/x 是 G:/x */
export function resolveSearchPath(base: string, p: string, os: PathOs = here()): string {
  // $HOME、${HOME}、$env:USERPROFILE、%USERPROFILE% 也是用户目录：不换的话会被当成工作目录下的相对路径，
  // 在 ~/.claude、~/.agents/skills 里翻找就查不出来（2026-12-01 实跑）
  let q = p
    .replace(/^(?:\$\{?HOME\}?|\$env:(?:USERPROFILE|HOME)|%USERPROFILE%)(?=[\\/]|$)/i, () => os.home)
    .replace(/^~(?=[\\/]|$)/, () => os.home)
  if (os.path.sep === '\\') q = q.replace(/^\/(?:mnt\/)?([a-zA-Z])(?=\/|$)/, '$1:')
  // 只写盘符（`G:`、`/g`）是盘符根；按路径规则解析会变成那个盘的当前目录
  return os.path.resolve(base, /^[a-z]:$/i.test(q) ? `${q}\\` : q)
}

const isDir = (p: string) => {
  try {
    return statSync(p).isDirectory()
  } catch {
    return false
  }
}

/**
 * 这条命令跑的时候可能在哪些目录：前面的 cd 不一定成功（`cd x; …`）或看不出换到哪（`cd "$X"`）时，换之前的也算。
 * 一定跑到过、目录也确实在的，换得成
 */
export function dirsAt(cwd: string, x: ShellCommand, os: PathOs = here()): string[] {
  let dirs = [cwd]
  for (const { to, sure, ran } of x.cds) {
    const next = to ? dirs.map((d) => resolveSearchPath(d, to, os)) : []
    // 每次不确定的 cd 都会让可能的目录翻倍，只留前面的（最开始的目录一直在里面）
    dirs = [...new Set(next.length && (sure || (ran && next.every(isDir))) ? next : [...dirs, ...next])].slice(0, 32)
  }
  return dirs
}

/** 程序、编辑器扩展、面板数据所在的目录：在这里面翻找的多半是在找程序 */
function toolDirs(): string[] {
  const home = homedir()
  return [
    path.join(home, '.vscode'),
    path.join(home, '.cursor'),
    path.join(home, 'AppData'),
    DATA_DIR,
    ...['ProgramFiles', 'ProgramFiles(x86)', 'ProgramData'].map((k) => process.env[k] ?? '').filter(Boolean),
  ]
}

/**
 * 技能和 CLI 自己的目录：~/.agents/skills、各 CLI 的用户目录（CLI 定义的 auth.home，~/.claude 这类，里面还有会话记录）、
 * 面板每轮放技能的 run-skills。在这里翻找的多半是在找技能文件：用户点名的、角色带的技能面板已放进这一轮的技能目录
 */
function skillDirs(): string[] {
  const homes = CLIS.map((d) => d.auth?.home ?? '').filter(Boolean)
  return [expandHome(SKILL_TARGET), ...homes.map(expandHome), path.join(DATA_DIR, 'run-skills')]
}

/** 起点落在哪：盘符根、用户目录和它的上层、项目的上层算太大；项目根要带文件类型 */
export function searchScope(abs: string, root: string): Scope {
  const p = path.resolve(abs)
  const home = homedir()
  if (path.parse(p).root === p) return 'too-wide'
  if (inside(p, home) && !inside(path.resolve(root), p)) return 'too-wide'
  if (path.resolve(root) === p) return 'project-root'
  if (inside(p, path.resolve(root))) return 'too-wide'
  // 面板交给 Agent 的文件（后台命令的完整日志、交回结果的全文）：结果里写着「要细节用 rg 搜这个文件」，
  // 再按面板数据目录拦下就自相矛盾（2026-12-11 实跑导出：rg 编译日志被拦两次）
  if ([BG_LOG_DIR, HANDOFF_DIR].some((d) => inside(d, p))) return 'ok'
  if (skillDirs().some((d) => inside(d, p))) return 'skill-dir'
  if (toolDirs().some((d) => inside(d, p))) return 'tool-dir'
  return 'ok'
}

/**
 * 测试步骤归属：项目里标了「禁止子对话执行」（scope = parent）的步骤，合回后由父对话跑（ADR 0018）。
 * 子对话在自己的独立分支里跑这些命令时拒绝；共用目录的子对话没有「合回后父对话代跑」，照常自己跑
 */
export function testScopeDeny(c: GuardCtx, facts: HookFacts): string {
  if (!inWorktree(c)) return ''
  const own = c.project?.testSteps.length ? c.project.testSteps : c.task.testSteps
  const steps = [...own, ...(c.project ? pluginTestSteps(c.project) : [])].filter(
    (x) => x.enabled && x.scope === 'parent' && x.command.trim(),
  )
  const norm = (x: string) => x.replace(/\s+/g, ' ').trim()
  for (const s of segs(facts)) {
    const hit = steps.find((x) => norm(s).includes(norm(x.command)))
    if (hit)
      return `【面板】测试步骤「${hit.name}」在项目里设成了合回后由父对话跑，子对话不跑：在 submit_merge 的 tests 里写清你跑了哪些快速检查，父对话合回后会跑它。`
  }
  return ''
}

/**
 * UE 自动化测试（Automation RunTests、Gauntlet）不许跑：启动编辑器跑一次要几分钟，多半测不出这次改动的问题，
 * 用户 2026-11-23 定 UE 项目不再跑，验证到编译为止、要看功能是否正常改写 GameTest 脚本（2026-11-25 起由 UE 插件弹授权卡确认）。
 * 项目测试步骤里配了也一样拦；用户在对话里亲口要求时走 request_override 放行一次（ADR 0070）
 */
export function ueAutomationDeny(_c: GuardCtx, facts: HookFacts): string {
  const hit = segs(facts).find(isUeAutomationCommand)
  if (!hit) return ''
  return `【面板】${hit.slice(0, 80)} 是 UE 引擎的自动化测试（Automation / Gauntlet），这个面板里的 UE 项目不跑它：启动编辑器跑一次要几分钟，又测不出这次改动的问题。不要换个写法再跑。验证到编译通过为止；想确认功能在游戏里是否正常、并且有 ue_gametest 工具时，按 ue-gametest-authoring 技能写 GameTest 脚本、用 ue_gametest 跑（第一次跑会弹授权卡请用户确认，不用自己先问），用户不同意就只编译。`
}

/** 凭据可以写进去的文件（本机的环境变量文件，一般不进仓库）：设置里可以再加 */
const SECRET_OK = ['.env', '.env.*', '**/.env', '**/.env.*']

/**
 * 凭据守卫：密码、令牌、API key 不进项目文件（AGENTS.md 的硬规则，面板管的其他项目同样适用）。
 * 改文件时扫写进去的内容，shell 命令只在往文件里写（>、tee）时扫；本机的 .env 这类文件放行
 */
export function secretDeny(c: GuardCtx, facts: HookFacts): string {
  const tool = facts.tool
  if (!tool) return ''
  const ok = [...SECRET_OK, ...c.list('allow')].filter(Boolean)
  let text = ''
  if (tool.kind === 'edit') {
    const files = editPaths(facts).map((p) => rel(c.cwd, p) || p.replace(/\\/g, '/'))
    if (files.length && files.every((f) => ok.some((g) => globMatch(g, f)))) return ''
    text = Object.values(tool.input)
      .filter((v): v is string => typeof v === 'string')
      .join('\n')
  } else if (tool.kind === 'shell') {
    const cmd = String(tool.input.command ?? '')
    if (!/>|\btee\b/.test(cmd)) return ''
    text = cmd
  }
  if (!SECRET_RES.some((re) => re.test(text))) return ''
  return '【面板】要写进去的内容里像是有真实的密钥、令牌或私钥：凭据不进项目文件。改成从环境变量读（示例写 your-api-key 这类占位符）；确实要存，放到本机的 .env 这类不进仓库的文件里。'
}

/**
 * 这一轮中途调了 begin_edit：独立分支开好了，CLI 却还在原目录里跑（改文件工具的开关、改动核对都按原目录算）。
 * 提示词说「马上结束这一轮」，弱模型照样接着在分支目录里用命令改（实跑 2026-11-22：DeepSeek V4.1 Flash
 * 用 heredoc 改完，交修复被回「还没改代码」，又翻了 25 分钟面板源码）。这一轮里改文件、跑命令一律拦下，只让它结束
 */
function staleTurnDeny(c: GuardCtx, facts: HookFacts): string {
  const wt = c.task.worktree
  if (wt?.state !== 'active' || !c.cwd || inside(wt.path, c.cwd)) return ''
  if (facts.tool?.kind !== 'edit' && facts.tool?.kind !== 'shell') return ''
  return `【面板】独立分支 ${wt.branch} 已经开好（目录 ${wt.path}），但这一轮还在原目录 ${c.cwd} 里跑：这一轮不要再改文件、跑命令。用一两句写下查到的情况和打算怎么改，然后结束这一轮，面板马上在分支目录里接着做（那时改文件工具也能用）。`
}

/**
 * 独立分支越界：子对话在自己的 worktree 里干活，父对话交代里的绝对路径却指向原仓库，照抄就会直接改原分支的文件，
 * 绕过隔离和合并。改的文件不在自己的目录、也不在系统临时目录里就拒绝
 */
export function worktreeDeny(c: GuardCtx, facts: HookFacts): string {
  const stale = staleTurnDeny(c, facts)
  if (stale) return stale
  if (!inWorktree(c)) return ''
  const root = c.task.worktree!.path
  const original = c.project?.path
  // 原仓库里的一律不行（项目本身放在临时目录里时也一样）；其余只许自己的目录和系统临时目录
  const out = editPaths(facts)
    .map((p) => path.resolve(c.cwd, p))
    .find((p) => !inside(root, p) && ((!!original && inside(original, p)) || !inside(tmpdir(), p)))
  if (!out) return ''
  return `【面板】${out} 不在你的独立分支目录（${root}）里：你只改自己目录里的文件，父对话交代里的路径换成你目录下的同一个相对路径再改。`
}
