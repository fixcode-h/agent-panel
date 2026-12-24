import { PANEL_RUN_ENV } from '../../shared/mcp-library/plugin-entry.ts'
import { tracedEvents } from './cli-trace.ts'
import type { AskLike } from '../../shared/flow/ask.ts'
import { withLangNextTurns, withLangReminder, withLangSystemPrompt } from './prompt-lang-inject.ts'
import { effortEnv, getCli, isOffEffort, type BuildOptions, type CliDefinition } from '../../shared/clis.ts'
import { apiModelIdFor } from '../../shared/accounts.ts'
import { cliSettings } from '../../shared/settings.ts'
import { rpcSessionFor } from './rpc/index.ts'
import { hookTrustArgs } from './rpc/hook-trust.ts'
import { parserFor, type AskReply, type CliEvent } from './parsers.ts'
import { earlyExitError, runProcess, stderrTail, type ProcessResult } from './process.ts'
import type { TrackedOwner } from './orphans.ts'
import { t } from '../../shared/i18n.ts'
import { AUTO_ANSWER } from '../asks.ts'
import { prepareAuth } from '../accounts.ts'
import { getSettings } from '../settings.ts'
import { mcpConfig, mcpExtras } from '../../shared/cli-spec.ts'
import { mcpInjectArgs, mcpInjectFile } from '../../shared/mcp-library/inject.ts'
import type { McpServer } from '../../shared/library.ts'
import type { LibraryEntry } from '../mcp-library/file.ts'
import { injectable, pluginEntryOffArgs } from '../mcp-library/plugin-entries.ts'
import { applyConfigFiles, merge, openAskBridge, type Ask } from '../ask-mcp.ts'
import { APP_HINT } from '../app-actions/mcp.ts'
import { panelOff } from '../mounts/panel-off.ts'
import { claimPanelName, sweepPanelMcp } from '../panel/mcp-files.ts'
import { proxyForRun } from '../mcp-proxy/launch.ts'
import type { DeferredPluginServer } from '../plugins/more-tools.ts'
import type { ActionCaller } from '../app-actions/registry.ts'
import type { Orchestra } from '../../shared/engine/host.ts'
import type { Settings } from '../../shared/schema.ts'
import { supportedEffort } from '../models.ts'
import { log } from '../log.ts'
import { taskLog } from '../tasks/log.ts'
import { randomUUID } from 'node:crypto'
import { rm, mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { CACHE_DIR } from '../store.ts'
import { knownVersion } from '../detect.ts'
import { hasCurl } from './has-curl.ts'
import { expandHome } from '../cli/extras.ts'
import {
  HOOK_URL_ENV,
  hookInstall,
  HOOK_EVENTS_ENV,
  supportedEvents,
  versionAtLeast,
  type BeforeEndDecision,
  type BeforeEndInput,
  type HookAnswer,
  type HookFacts,
  type HookToolScope,
} from '../../shared/hooks/index.ts'
import type { HookEventName } from '../../shared/hooks/defs.ts'

/** 这一轮面板自己的临时目录（绝对路径）：放 CLI 要加载的桥接脚本等，用完删掉 */
export const scratchDir = () => path.join(CACHE_DIR, 'cli-run', randomUUID().slice(0, 12))

/**
 * 把角色说明写进这一轮的临时目录，返回目录和文件路径：CLI 定义里写了 systemPromptFileFlag 时用它代替参数里的多行文本
 */
export async function writeSystemPrompt(text: string) {
  const dir = scratchDir()
  const file = path.join(dir, 'system-prompt.md')
  await mkdir(dir, { recursive: true })
  await writeFile(file, text)
  return { dir, file }
}

/** 交给没有提问通道的 CLI 的一句用法说明 */
const ASK_HINT = '（需要向用户提问时，用工具 ask_user，不要把问题写成普通文字。）'
/** 没有插话协议的 CLI：用户可能中途补充要求，让它自己多次取 */
const NOTES_HINT =
  '（重要：开始动手前先调用 read_user_notes；之后每完成 2~3 个工具调用、以及准备执行耗时操作前再调用一次。' +
  '用户可能在你执行中补充要求：相关的按它调整方向继续当前任务，无关的先做完手上的事再处理，不要从头重做。）'

/**
 * 提问不交出去、就地回答的话：调用方给了改道（例如用户报的 Bug 要写进诊断报告，见 shared/bug/no-ask.ts）按它答；
 * 「提问」关着让 CLI 自己选；返回 undefined 才交给用户
 */
function selfAnswer(
  o: {
    askUser?: () => boolean
    askRedirect?: () => string | undefined
    autoAnswer?: (q: AskBrief) => string | undefined
  },
  q: AskBrief,
): AskReply | undefined {
  const to = o.askRedirect?.()
  if (to) return { allow: false, message: to }
  if (o.askUser?.()) return undefined
  const alt = o.autoAnswer?.(q)
  return alt ? { allow: false, message: alt } : AUTO_ANSWER
}

/** 提问的内容：「提问」关着时调用方可以把它记下来给用户看（工作流节点的「待你决定」） */
export type AskBrief = AskLike

/** 能就地回答的提问就地回答，返回答没答 */
function answerHere(
  o: Parameters<typeof selfAnswer>[0] & { owner?: TrackedOwner },
  ev: AskBrief & { reply: (r: AskReply) => void },
) {
  const self = selfAnswer(o, ev)
  if (!self) return false
  // 记进对话日志：用户没看到这个问题，事后要能查到问过什么、面板替他答了什么（导出包带着日志）
  taskLog(o.owner?.taskId ?? '', '提问被自动作答', {
    title: ev.title,
    questions: ev.questions?.length,
    answer: self.message,
    step: o.owner?.step || undefined,
  })
  ev.reply(self)
  return true
}

/** 执行中控制 CLI：插话（把要求交给正在跑的这一轮）、中断（让 CLI 自己停下这一轮，会话保存完整） */
export interface CliControl {
  steer: (text: string) => Promise<boolean>
  interrupt: () => boolean
  /** 插话要等 CLI 的下一个模型请求才取走（Pi）：确认接受不等于已经读到 */
  deferSteer?: boolean
  /** 插话被正在执行的命令挡着时让 CLI 马上处理（见 rpc.redirect）；返回是否这样做了 */
  redirect?: (note: string) => Promise<boolean>
}

/** 中断后等 CLI 自己收尾的时间，超过就直接结束进程 */
const INTERRUPT_GRACE_MS = 8000
/** 保活结束、关掉输入后等 CLI 自己退出的时长，过了就结束进程（见 armExit） */
const EXIT_GRACE_MS = 15_000
/** 停止时带上这个原因（abort(HARD_STOP)）：不发中断等它收尾，直接结束进程。CLI 已经卡住时，它不会理会中断 */
export const HARD_STOP = 'hard-stop'

/**
 * 调用一次 CLI，把输出统一成 CliEvent。Claude Code、Command Code 是「stdin 写任务描述 + stdout 一行一个事件」，
 * Codex 走 app-server 协议（流式输出只有它有）。任务执行和 AI 创建共用这里。
 */
export async function invokeCli(o: {
  cliId: string
  /**
   * 这一轮的设置（shared/settings.ts 的 runSettings）：接口、密钥、模型前缀都从它取。
   * 忘了传的症状是「模型名是 A 家的、地址是 B 家的」：env 是调用方按 A 家算的，这里按 CLI 自己绑的 B 家去配。
   * 不给时用现在存着的（用账号、或者 CLI 自己绑着那家时两份一样）
   */
  settings?: Settings
  command: string
  build: BuildOptions
  cwd: string
  env: NodeJS.ProcessEnv
  input: string
  signal?: AbortSignal
  timeoutMs: number
  /**
   * 等协议请求回复的超时（RPC 类 CLI 的握手 / 开一轮 / 插话）。不写用 session 层的默认值；
   * 环境性失败重试那一轮由 runner 放宽（按桥接扩展加载预算推导）
   */
  requestTimeoutMs?: number
  idle?: Parameters<typeof runProcess>[0]['idle']
  onEvent: (ev: CliEvent) => void
  /**
   * CLI 的提问要不要交给用户（会话上的「提问」开关，执行中也能改，所以每次问的时候再看）；
   * 不交时让 CLI 自己选最合适的做法。审批（命令、改文件）按设置里的权限，CLI 要确认时总是交给用户
   */
  askUser?: () => boolean
  /** 提问改道：返回一句话时 CLI 的提问不交给用户，用这句话回答（开关开着也一样）；审批不受影响 */
  askRedirect?: () => string | undefined
  /** 「提问」关着时的回答换成这句（返回空就用通用的 AUTO_ANSWER）；调用方顺便把问题记下来给用户看 */
  autoAnswer?: (q: AskBrief) => string | undefined
  /** 不给没有提问通道的 CLI 加提问工具（调用方自己带了提问的办法，例如 UI 设计的 ask_user） */
  noAskTool?: boolean
  /** 不在输入末尾补语言提醒：压缩、审查这类参数另有含义的操作（见 prompt-lang-inject.ts） */
  noLangReminder?: boolean
  /** 审批和要交给用户的提问；不给时作为 ask 事件交给 onEvent（任务页自己存在任务里） */
  onAsk?: (ev: Extract<CliEvent, { type: 'ask' }>) => void
  /** 拿到执行中控制 CLI 的方法 */
  onControl?: (c: CliControl) => void
  /**
   * 用户在执行中补充的信息（CLI 配置里 notes 为真时由调用方挂上）：
   * 这一轮里模型可以用面板的工具 read_user_notes 取走
   */
  readNotes?: () => string[]
  /**
   * 对话页还开着时：回复完让模型停在 wait_user_message 上等用户下一句，
   * 用户发消息时由面板直接交回这个进程（不用结束再 --resume）；用户离开时返回空
   */
  waitUser?: () => Promise<string | null>
  /**
   * 面板保活：这一轮结束后先不关进程，用户的下一条消息在同一进程里开下一轮（不用重启 CLI 再 --resume）。
   * 对话页还开着、用户还在这个对话里时返回 true；用户离开后返回 null，进程正常退出
   */
  keepAlive?: () => Promise<string | null>
  /** 模型这一轮已经调过 wait_user_message 等过下一句：结束时不用再保活一次 */
  waited?: () => boolean
  /** 随这一轮一起给模型看的图片（本机路径）：Codex 用 localImage，Claude Code 把图片放进消息里 */
  images?: string[]
  /** 这一轮额外交给 CLI 的其他 MCP 服务；CLI 定义里没写怎么接 MCP 时忽略。more：有工具收进面板的 more_tools 时经它代调 */
  mcp?: { name: string; url: string; more?: DeferredPluginServer }[]
  /**
   * 项目「能力」里打开了的、全局 MCP 库里按项目生效的条目（server/mcp-library/run.ts）：
   * 只交给条目选了的、CLI 定义写了 mcpStore.inject 的 CLI，其余 CLI 是退回全局写入的，这里不再带
   */
  projectMcp?: LibraryEntry[]
  /** 编排工具：和提问、等下一句一起挂在面板的 MCP 上 */
  orch?: Orchestra
  /** 操控软件的动作（app_actions / app_do）：对话的调用才给，值是调用者（见 ADR 0011） */
  app?: ActionCaller
  /** 设置里手动改的上下文窗口、最大输出：CLI 定义里写了 limitFile 时，这一轮写进它的配置文件 */
  limits?: { context?: number; maxOutput?: number }
  /** 这个进程是哪个对话（含子对话、子任务、工作流）起的：进程面板按它归属和统计内存 */
  owner?: TrackedOwner
  /** CLI 取了面板的工具清单（字数）：会话栏的上下文细分用 */
  onTools?: (listed: { name: string; chars: number }[], deferred: { name: string; chars: number }[]) => void
  /**
   * 结束前钩子（ADR 0049）：模型准备结束这一轮时问一次，拦住就在同一轮里接着做。
   * CLI 定义里写了 hooks.beforeEnd、这一轮挂了编排工具时才装；不给时照旧只靠一轮结束后的提醒
   */
  beforeEnd?: (input: BeforeEndInput) => Promise<BeforeEndDecision>
  /**
   * 工具前、工具后、上下文恢复（ADR 0049 第二期）：hookEvents 是这一轮有人用的事件（开着的内置钩子、范围对得上的用户钩子），
   * 只装这几个；onHook 按事件和从原生输入里取出的事实回答
   */
  hookEvents?: HookEventName[]
  /** 工具前 / 工具后各自关心哪几类工具（见 shared/hooks/index.ts 的 HookToolScope） */
  hookTools?: HookToolScope
  onHook?: (event: HookEventName, facts: HookFacts) => Promise<HookAnswer>
}): Promise<ProcessResult> {
  // 模型请求轨迹（见 cli-trace.ts）：每个事件先记一笔再交给调用方，状态诊断按它说清「等待模型」卡在哪
  // 保活的后续每一轮也补语言提醒（见 prompt-lang-inject.ts）
  o = { ...o, onEvent: tracedEvents(o.owner?.taskId ?? '', o.owner?.step, o.onEvent), ...withLangNextTurns(o) }
  const def = getCli(o.cliId)!
  // 旧设置里的模型可能没带 API 的 provider 前缀（例如 deepseek/...），执行前按当前 API 归一化
  const settings = o.settings ?? (await getSettings())
  const cs = cliSettings(settings, o.cliId)
  const model = apiModelIdFor(o.build.model ?? '', def.auth, cs.api)
  const req = model === o.build.model ? o.build : { ...o.build, model }
  // 模型不认的思考强度会让 CLI 启动即报错退出（退出码 1），整个任务白跑：按读到的模型能力换成最接近的那档
  const effort = await supportedEffort(o.cliId, model, req.effort, settings)
  if (effort !== (req.effort ?? ''))
    log.info('agent', `模型 ${model} 不支持 ${req.effort}，这次${effort ? `用 ${effort}` : '不带思考强度'}`, {
      cli: o.cliId,
    })
  // API 方式下这一轮要思考：加上 CLI 定义里打开思考的参数（Codex 对第三方接口的模型默认不要思考摘要）
  const thinkArgs = cs.api && effort && !isOffEffort(def, effort) ? (def.auth?.api?.thinkArgs ?? []) : []
  const picked =
    effort === req.effort && !thinkArgs.length
      ? req
      : { ...req, effort, extraArgs: [...(req.extraArgs ?? []), ...thinkArgs] }
  // 这一档要靠环境变量生效的（Claude Code 关思考），按最终用的强度加上
  // 设置里的开关（参数规则按 opt.<id> 判断）：调用方没给时用这个 CLI 现在的设置。
  // 回复语言规则在这里统一放进系统提示词，所有调用方都一样（见 prompt-lang-inject.ts）
  const withLang = await withLangSystemPrompt(def, picked.options ? picked : { ...picked, options: cs.options }, o.env)
  // 带上「面板起的」标记：插件给面板外用的 MCP 条目被 CLI 自己读到时据此不再给工具（shared/mcp-library/plugin-entry.ts）
  const env: NodeJS.ProcessEnv = { ...effortEnv(def, effort, withLang.env), [PANEL_RUN_ENV]: '1' }
  let build = withLang.build
  // 角色说明（多行）不走参数：能传文件的 CLI 写进这一轮的临时目录，参数里只放路径。
  // Windows 上参数里的换行会把 cmd.exe 转发的整条命令行截断，后面的参数（Pi 的 -e 桥接扩展）就全丢了
  let promptDir = ''
  if (def.systemPromptFileFlag && build.systemPrompt) {
    try {
      const written = await writeSystemPrompt(build.systemPrompt)
      promptDir = written.dir
      build = { ...build, systemPrompt: written.file, systemPromptFile: true }
    } catch (e) {
      // 写不成就照旧把文本放进参数：提示词会变成一行，但这一轮照常跑（见 process.ts）
      log.warn('agent', `${def.name} 的角色说明写入失败，改为直接放参数里`, { error: (e as Error).message })
    }
  }
  // 停止时先让 CLI 自己中断这一轮（会话里留下完整的记录，继续时上下文还在），一会儿还没退出再结束进程
  let control: CliControl = { steer: async () => false, interrupt: () => false }
  const setControl = (c: CliControl) => {
    control = c
    o.onControl?.(c)
  }
  const hard = new AbortController()
  const onStop = () => {
    if (o.signal?.reason === HARD_STOP || !control.interrupt()) return hard.abort()
    setTimeout(() => hard.abort(), INTERRUPT_GRACE_MS).unref?.()
  }
  if (o.signal?.aborted) hard.abort()
  else o.signal?.addEventListener('abort', onStop, { once: true })
  // 没有提问通道的 CLI（无界面运行的 Command Code）：这一轮临时接一个提问工具，
  // 模型调用时一直等到用户回答。Claude Code、Codex 走自己的协议，不需要
  let restore: (() => Promise<void>) | undefined
  let bridge: ReturnType<typeof openAskBridge> | undefined
  let slot: ReturnType<typeof claimPanelName> | undefined
  let run = { ...o, settings, build, env }
  // 结束前钩子只给挂了编排工具的调用（对话、子任务、节点）：压缩、审查这类操作只挂提问工具，不该被拦住
  // 本机装的版本比实测过的老时不装那几个事件（读不到版本照装），见 CLI 定义里的 minVersion
  const can = supportedEvents(def.hooks, knownVersion(def.id))
  const hookActive: HookEventName[] = !o.orch
    ? []
    : [...(o.beforeEnd ? (['turn.beforeEnd'] as const) : []), ...(o.onHook ? (o.hookEvents ?? []) : [])].filter((e) =>
        can.includes(e),
      )
  const hookSpec = hookActive.length ? def.hooks : undefined
  const servers = def.mcp ? [...(o.mcp ?? [])] : []
  // 外部 MCP 服务改由面板代理（ADR 0085）：算好这一轮哪些代理、哪些照旧直接挂；算不出来照旧
  const proxy = def.mcp && o.orch ? await proxyForRun(def, proxyOpts(o, servers)) : undefined
  let input = o.input
  const askable = !!o.askUser && !o.noAskTool
  // 常驻 RPC 有真正的插话通道（turn/steer、Pi 的 steer），补充不用再靠 MCP 工具拉取；
  // 「等下一句」现在由面板在自己这一轮结束时保活（见 keepAlive），工具留着给模型主动等的场景：
  // 模型在回复里调用它时，这一轮不结束、把进程留住，用户下一句交回同一个进程
  const nativeAsk = def.rpc?.nativeAsk
  // notes 与 steer 不互斥：steer 是控制消息，CLI 不在活跃轮次里时会返回 false，
  // 这时补充消息就彻底丢了。两个通道都开，模型下一轮可以自己从 notes 取。
  const notes = def.notes ? o.readNotes : undefined
  const wait = def.notes && !nativeAsk ? o.waitUser : undefined
  const own = (askable || notes || wait) && !nativeAsk
  if (def.mcp && (own || o.orch)) {
    // 用户开着「提问」时把问题交给页面；关着时让模型自己选最合适的做法
    const ask: Ask = (ev) => answerHere(o, ev) || (o.onAsk ? o.onAsk(ev) : o.onEvent(ev))
    bridge = openAskBridge({
      ...(own && askable ? { ask } : {}),
      ...(own && notes ? { notes } : {}),
      ...(own && wait ? { wait } : {}),
      ...(o.orch ? { orch: o.orch } : {}),
      ...(o.orch && o.app ? { app: o.app } : {}),
      ...(o.onTools ? { onTools: o.onTools } : {}),
      ...(hookSpec ? { hook: { spec: hookSpec, beforeEnd: o.beforeEnd, on: o.onHook } } : {}),
      ...(proxy?.session ? { proxy: proxy.session } : {}),
      plugins: (o.mcp ?? []).flatMap((x) => x.more ?? []),
    })
    // 钩子命令、Command Code 的 mod 从环境变量取转发地址（Pi 的扩展用 {url}/hook）
    // 写在扩展里的钩子（Pi、Command Code）按 HOOK_EVENTS_ENV 决定问哪些事件
    if (hookSpec)
      run = {
        ...run,
        env: { ...run.env, [HOOK_URL_ENV]: `${bridge.url}/hook`, [HOOK_EVENTS_ENV]: hookActive.join(',') },
      }
    // 写配置文件接 MCP 的 CLI（Command Code、Pi）：同一个目录里平时只有一项 agent-panel，
    // 同时在跑的另几轮才带后缀，不然后写的会把先写的那一项冲掉（见 panel-mcp-files.ts）。用参数传的保持固定的名字
    const fileBased = Object.keys(def.mcp.files ?? {}).length > 0
    if (fileBased) slot = claimPanelName(o.cwd, bridge.url.slice(-6))
    servers.unshift({ name: slot?.name ?? 'panel', url: bridge.url })
    if (o.orch && o.app) input = `${input}\n\n${APP_HINT}`
    if (own) {
      // 用户开着「提问」时告诉模型有这个工具，免得它把问题写成普通文字
      if (askable && o.askUser?.() && !o.askRedirect?.()) input = `${input}\n\n${ASK_HINT}`
      // 没有插话协议的 CLI：补充登记给它，让模型中途自己取
      if (notes) input = `${input}\n\n${NOTES_HINT}`
      // 不再提示「每轮回复完成后调用 wait_user_message」：保活由面板在这一轮结束时自己做（见 keepAlive），
      // 这句提示会让模型做完一步就调它把自己挂起，表现为「走一步就停，催一下又走一步」（用户报过，ADR 0037）。
      // 工具照样挂着：打开对话页时的预热会明确让它调，模型真做完了也可以自己调
    }
  }
  // 语言提醒放在最后（上面这些用法说明也在它前面）：长提示词里夹在中间的规则容易被忽略
  input = withLangReminder(input, o.noLangReminder || !!build.op || !!build.textOnly)
  // 挂载到这个 Agent 的那一份（ADR 0113）在面板里关掉：设置能并进钩子那份就并进去，不能的单独传
  const mountOff = await panelOff(def)
  // 配置里写 {dir} 的文件（Pi 的桥接扩展）放进面板自己的临时目录，不进用户的项目：
  // 项目只读、目录被占用时也不受影响，进程崩溃后留下的也只在面板的缓存里
  const dir = def.mcp && servers.length ? scratchDir() : ''
  if (def.mcp && servers.length) {
    const tools = servers.map((s) => mcpConfig(def.mcp!, s.name, s.url, dir))
    // 按设置里的开关才注入的扩展（Pi 的联网搜索）用面板自己的那一项填地址：
    // 用户自己配的 MCP 服务器没有这个端点
    const extras = mcpExtras(def.mcp!, servers[0]!.name, servers[0]!.url, dir, build.options)
    // 钩子是一条命令的 CLI（Claude Code、Codex）：转发脚本和钩子配置也放进这一轮的临时目录
    // 本机版本确定支持 HTTP 钩子时直接 POST 到面板（读不到版本不换：老版本不认会静静地不跑，守卫就失效了）
    const ver = knownVersion(def.id)
    const http = !!hookSpec?.http && /\d+\.\d+\.\d+/.test(ver ?? '') && versionAtLeast(ver, hookSpec.http.minVersion)
    const hooks =
      hookSpec && bridge
        ? hookInstall(hookSpec, dir, hookActive, {
            tools: o.hookTools,
            ...(http ? { httpUrl: `${bridge.url}/hook` } : {}),
            // 不支持 HTTP 钩子的命令类钩子（Codex、老版本 Claude Code）：本机有 curl 就直接 POST 到面板，不起 node
            ...(hasCurl() ? { curlUrl: `${bridge.url}/hook` } : {}),
          })
        : { args: [], files: [], env: {} }
    // 几个工具写进同一个配置文件时先合在一起，一次写进去
    const files = new Map<string, unknown>()
    for (const f of [
      ...tools.flatMap((x) => x.files),
      ...extras.files,
      ...hooks.files,
      ...mountOff.beside(hooks.files),
    ])
      files.set(
        f.path,
        files.has(f.path) && typeof f.content !== 'string' ? merge(files.get(f.path), f.content) : f.content,
      )
    try {
      // 先清掉以前没来得及删的面板条目（面板被关掉、崩溃时留下的），项目里不会越积越多
      if (slot) await sweepPanelMcp(o.cwd)
      restore = await applyConfigFiles(
        o.cwd,
        [...files].map(([p, content]) => ({ path: p, content })),
      )
      // 接着 run 往下改（不从 o 重来）：o 里没有上面按思考强度补的环境变量和钩子的转发地址
      // 转发脚本的路径也放进环境变量：钩子命令引用它（见 HOOK_SCRIPT_ENV），命令本身每轮不变
      run = {
        ...run,
        env: { ...run.env, ...hooks.env },
        build: {
          ...build,
          extraArgs: [...(build.extraArgs ?? []), ...tools.flatMap((x) => x.args), ...extras.args, ...hooks.args],
        },
        input,
      }
    } catch (e) {
      // 配置没写成：参数也不加（Pi 的 -e 指向不存在的文件会直接退出），这一轮没有面板的工具，但照常执行。
      // 提示里也不提这些工具，免得模型去调一个不存在的工具
      const message = t('没能接上面板的工具（{error}），这一轮不能向你提问、也收不到执行中的补充', {
        error: (e as Error).message,
      })
      log.warn('agent', `${def.name} 的面板工具配置写入失败`, { cwd: o.cwd, error: (e as Error).message })
      o.onEvent({ type: 'notice', text: message, failed: true })
    }
  }
  // 面板服务接上了（参数换过）才只挂面板：没接上时 CLI 照旧自己读配置，不能一个外部服务都没有
  const proxied = proxy?.args(
    run.build !== build,
    servers.map((x) => x.name),
  )
  const lib = await libraryArgs(def, o.projectMcp, servers, proxied)
  const libArgs = [...lib.args, ...(await mountOff.args(run.build.extraArgs))]
  if (libArgs.length) run = { ...run, build: { ...run.build, extraArgs: [...(run.build.extraArgs ?? []), ...libArgs] } }
  const restoreLimits = await applyLimitFile(def, o.cwd, model, cs.api ? undefined : o.limits)
  try {
    return await invoke(run, def, setControl, hard.signal, () => hard.abort())
  } finally {
    o.signal?.removeEventListener('abort', onStop)
    bridge?.close()
    await restore?.().catch(() => {})
    slot?.release()
    await restoreLimits?.().catch(() => {})
    if (dir) await rm(dir, { recursive: true, force: true }).catch(() => {})
    if (promptDir) await rm(promptDir, { recursive: true, force: true }).catch(() => {})
    if (lib.dir) await rm(lib.dir, { recursive: true, force: true }).catch(() => {})
  }
}

/** 代理开跑要的几样：项目、对话标题取自调用者和进程归属 */
const proxyOpts = (o: Parameters<typeof invokeCli>[0], servers: { name: string }[]) => ({
  cwd: o.cwd,
  projectId: o.app?.projectId ?? '',
  taskTitle: o.owner?.title ?? '',
  orch: o.orch,
  projectMcp: o.projectMcp,
  own: servers.map((x) => x.name),
})

/** 这一轮怎么带上用户 MCP 库里的条目：要加的参数，和跑完要删的目录（条目只能从文件读的 CLI 才有，Pi 的扩展） */
async function libraryArgs(
  def: CliDefinition,
  entries: LibraryEntry[] | undefined,
  servers: { name: string }[],
  proxied: string[] | undefined,
): Promise<{ args: string[]; dir?: string }> {
  // 「只挂面板」时全局配置整个不读，不用再逐条关里面的（插件给面板外用的入口、这一轮不带的库条目）
  if (proxied) return { args: proxied }
  const carried = projectMcpFor(def, entries, servers)
  const file = await projectMcpFile(def, carried)
  const used = [...carried, ...servers].map((x) => x.name)
  return {
    args: [
      ...(file?.args ?? mcpInjectArgs(def.mcpStore, await injectable(def, carried))),
      ...(await pluginEntryOffArgs(def, used)),
    ],
    dir: file?.dir,
  }
}

/** 这一轮要带给这个 CLI 的 MCP 库条目；和面板、插件的服务同名的跳过（那几个是这一轮自己的） */
function projectMcpFor(def: CliDefinition, entries: LibraryEntry[] | undefined, taken: { name: string }[]) {
  const names = new Set(taken.map((x) => x.name))
  return (entries ?? []).filter((e) => e.clis.includes(def.id) && !names.has(e.server.name)).map((e) => e.server)
}

/** 给只能从文件读的 CLI：写出那个文件，返回带它的参数和要删的目录；写不成不拦着执行（这一轮没有库里的工具） */
async function projectMcpFile(def: CliDefinition, carried: McpServer[]) {
  const dir = scratchDir()
  const f = mcpInjectFile(def.mcpStore, carried, dir)
  if (!f) return undefined
  try {
    await mkdir(dir, { recursive: true })
    await writeFile(f.path, f.content, 'utf8')
    return { args: f.args, dir }
  } catch (e) {
    log.warn('exec', 'MCP 库的条目没能写成这一轮的文件', { cli: def.id, error: (e as Error).message })
    return undefined
  }
}

/**
 * 账号方式下手动改的上下文窗口、最大输出：CLI 只从配置文件读时（Pi 的 models.json modelOverrides），
 * 这一轮里写进去，结束后还原。写不成不拦着执行，CLI 按模型自己的窗口来
 */
async function applyLimitFile(
  def: NonNullable<ReturnType<typeof getCli>>,
  cwd: string,
  model: string,
  limits: { context?: number; maxOutput?: number } | undefined,
) {
  const spec = def.limitFile
  const at = model.indexOf('/')
  if (!spec || !limits || at <= 0) return undefined
  const entry: Record<string, number> = {}
  if (spec.context && limits.context) entry[spec.context] = limits.context
  if (spec.maxOutput && limits.maxOutput) entry[spec.maxOutput] = limits.maxOutput
  if (!Object.keys(entry).length) return undefined
  const keys = spec.at
    .replaceAll('{provider}', model.slice(0, at))
    .split('.')
    .map((k) => (k === '{model}' ? model.slice(at + 1) : k))
  const content = keys.reduceRight<unknown>((v, k) => ({ [k]: v }), entry)
  return applyConfigFiles(cwd, [{ path: expandHome(spec.file), content }]).catch((e: Error) => {
    log.warn('agent', `${def.name} 的上下文窗口写入配置失败`, { error: e.message })
    return undefined
  })
}

async function invoke(
  o: Parameters<typeof invokeCli>[0],
  def: NonNullable<ReturnType<typeof getCli>>,
  setControl: (c: CliControl) => void,
  signal: AbortSignal,
  /** 直接结束进程（不发中断）：保活结束后 CLI 不退出时用 */
  kill?: () => void,
): Promise<ProcessResult> {
  // 按这个 CLI 现在用账号还是 API，先把它的配置文件改成对应的样子
  await prepareAuth(o.cliId, { settings: o.settings })
  // 带上本机版本：老版本不认的参数（规则里的 minVersion）不加，免得启动即报错
  const built = def.buildArgs({ ...o.build, cliVersion: knownVersion(def.id) })
  // 钩子要先信任才会跑的 CLI：信任随参数带过去，不写它的配置文件（见 rpc/hook-trust.ts）
  const args = [
    ...built,
    ...(await hookTrustArgs(def, {
      command: o.command,
      args: built,
      cwd: o.cwd,
      env: o.env,
      version: knownVersion(def.id),
    })),
  ]
  const toJson = (line: string) => {
    const t = line.trim()
    if (!t.startsWith('{')) return undefined
    try {
      return JSON.parse(t)
    } catch {
      return undefined
    }
  }

  const emit = (ev: CliEvent) => {
    if (ev.type !== 'ask') return o.onEvent(ev)
    // 就地答了（「提问」关着）：CLI 拿到回答后重新发一次模型请求，从这里按「刚交出去」重新计时。
    // 不然沿用答之前「输出到一半」的 30 秒，高强度思考的模型想半分钟就被标成没响应（2026-12-18 用户报）
    if (ev.kind === 'question' && answerHere(o, ev)) return o.onEvent({ type: 'request_start' })
    return o.onAsk ? o.onAsk(ev) : o.onEvent(ev)
  }

  const parse = parserFor(o.cliId, o.cwd)

  if (def.protocol === 'rpc') {
    // 所有常驻协议走同一个会话引擎：握手、请求/回复配对、超时、插话、中断、收尾都一样，
    // 各家发什么、怎么判断结束由定义里的 rpc 配置或 codex / claude 适配器决定
    // 请求超时时把进程状态和 stderr 带进错误里：用户能自己看出是启动卡住、还是进程已经崩了
    let exited = false
    let stderrBuf = ''
    /**
     * 保活结束、输入已经关了，CLI 却一直不退出（还挂着自己的后台任务、卡在收尾）：这一份执行永远收不完，
     * 执行位一直占着，之后交给这个对话的消息（父对话交代任务、用户再发一句）全都卡住。限时后直接结束进程
     */
    let exitTimer: ReturnType<typeof setTimeout> | undefined
    /** 是 armExit 到点结束的进程：这一轮早就正常结束了，不能算成「被停止」 */
    let forcedExit = false
    const armExit = () => {
      if (exitTimer || exited || !kill) return
      exitTimer = setTimeout(() => {
        if (exited) return
        log.warn('agent', `${def.name} 关掉输入后没有退出，结束进程`, { cwd: o.cwd, graceMs: EXIT_GRACE_MS })
        forcedExit = true
        kill()
      }, EXIT_GRACE_MS)
      exitTimer.unref?.()
    }
    const session = rpcSessionFor(def, {
      cwd: o.cwd,
      input: o.input,
      images: o.images,
      build: o.build,
      onEvent: emit,
      // 对话页还开着、用户也没点停止：一轮结束后留住进程，下一条消息在同一进程里开下一轮
      hold: () => !!o.keepAlive && !signal.aborted && !o.signal?.aborted,
      next: async () => {
        if (signal.aborted || o.signal?.aborted) return null
        const text = await (o.keepAlive?.() ?? Promise.resolve(null)).catch((e: unknown) => {
          armExit()
          throw e
        })
        // 不再等下一句（用户离开、收尾、关闭 Agent）：会话随后关掉输入让 CLI 自己退出，限时内没退就结束进程
        if (text === null) armExit()
        return text
      },
      waited: o.waited,
      diagnose: { alive: () => !exited, stderr: () => stderrTail(stderrBuf, 40, def.stderrNoise) },
      requestTimeoutMs: o.requestTimeoutMs,
    })
    setControl({
      steer: (text) => session.steer(text),
      interrupt: () => session.interrupt(),
      deferSteer: def.rpc?.deferSteer,
      ...(def.rpc?.redirect ? { redirect: (note: string) => session.redirect(note) } : {}),
    })
    // 面板保活：一轮结束后不关进程，用户的下一条消息在同一进程里开下一轮。
    // 只在适配器支持时启用；不支持的一轮一个进程
    try {
      const r = await runProcess({
        command: o.command,
        args,
        cwd: o.cwd,
        env: o.env,
        owner: o.owner,
        signal,
        timeoutMs: o.timeoutMs,
        // 保活期间在等用户下一句，不算卡住
        idle: o.idle && o.keepAlive ? { ...o.idle, busy: () => session.waiting || !!o.idle?.busy?.() } : o.idle,
        onSpawn: (io) =>
          session.start({
            write: (s) => io.write(s),
            end: () => io.end(),
          }),
        onStderr: (text) => {
          stderrBuf = (stderrBuf + text).slice(-4000)
        },
        onLine: (line) => session.line(line),
      })
      exited = true
      clearTimeout(exitTimer)
      // 这一轮已经报完结果、只是关输入后不退出被结束：按正常退出交回，别显示成「已停止」
      if (forcedExit && session.finished && r.killed) return { ...r, killed: null, code: 0 }
      // 没等到这一轮结束就退出了（崩溃、配置错误、登录过期、被外部杀掉），算失败；原因怎么写见 earlyExitError
      if (!session.finished && !r.killed && !r.spawnError)
        o.onEvent({ type: 'result', ok: false, error: earlyExitError(def, r, stderrBuf) })
      return r
    } finally {
      clearTimeout(exitTimer)
      session.close()
    }
  }

  return runProcess({
    command: o.command,
    args,
    cwd: o.cwd,
    env: o.env,
    owner: o.owner,
    stdin: o.input,
    signal,
    timeoutMs: o.timeoutMs,
    idle: o.idle,
    onLine: (line) => {
      const obj = toJson(line)
      if (obj) for (const ev of parse(obj)) emit(ev)
    },
  })
}
