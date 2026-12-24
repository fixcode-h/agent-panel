import type { z } from 'zod'
import type { HookInput, HookOutput } from '../../shared/hooks/defs.ts'
import type { PluginConfig } from '../../shared/plugins/types.ts'
import type { ExternalFindSource } from '../../shared/capability-router/find/types.ts'
import type { NearRoot } from '../../shared/external/near.ts'
import type { Companion, CompanionCtx } from '../../shared/mounts/companions.ts'

export type {
  ExternalFindSource,
  FindHit,
  FindKind,
  FindLang,
  FindOutcome,
  FindRequest,
} from '../../shared/capability-router/find/types.ts'
export type { NearRoot } from '../../shared/external/near.ts'
export type { Companion, CompanionCtx, CompanionServer } from '../../shared/mounts/companions.ts'

/**
 * 插件服务端 SDK（ADR 0059）：插件包里 server 入口的约定。只有类型，插件仓库（fixcode-h/agent-plugins）里有一份副本，
 * 改了这里要同步过去，有不兼容的改动时把 PLUGIN_API 加一。
 *
 * 入口是一个 ESM 文件，默认导出 activate(ctx)，返回 ServerPlugin。插件打开时调用一次，关掉、删除、参数要求重启时调 stop。
 * 入口在面板进程里运行，自己的依赖打包进去；node: 内置模块直接用。
 */

export type McpContent = { type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string }
export interface McpResult {
  content: McpContent[]
  isError?: boolean
  /**
   * 改文件类工具（effect: 'edit'）这次实际改了哪些文件（插件接口 3）：本机路径，绝对路径或相对对话工作目录。
   * 面板据此把它们算进这一轮的改动、完成依据和改动归属；不交给 Agent
   */
  changed?: string[]
  /**
   * 验证类工具（effect: 'verify'）的结论（插件接口 3）：name 是验证的名字（例如「蓝图编译」），files 是验证覆盖的文件，
   * 不写时算覆盖这一轮插件改过的全部文件。isError 为真时按没通过算。不交给 Agent
   */
  verified?: {
    passed: boolean
    name?: string
    files?: string[]
    /**
     * 跑的是哪份测试脚本、哪一次（插件接口 22）。面板不再读：以前靠它把主对话代跑的结论交回子对话，
     * 2026-12-23 去掉了（ADR 0093）；字段留着，还在带它的插件不用改
     */
    scenario?: string
    run?: string
  }
  /**
   * 结构化结果（MCP 的 structuredContent）：返回的是一个 JSON 对象时带上，脚本式调用（Pi 的 codemode、Claude Code 的代码模式）
   * 可以直接拿字段用，不用解析文字。content 里放同一份对象的紧凑 JSON（一个 text 块），两边必须一致：
   * Claude Code 2.1.329 有它时只把它（序列化后）交给模型、不看 content。所以 content 还有别的块（提示、图片）时面板会去掉它，
   * 超过结果上限时也去掉（交回截断后的文字和完整文件路径）。不是对象（数组、纯文字）时不写
   */
  structuredContent?: Record<string, unknown>
}

/**
 * 工具对项目做什么（插件接口 3）。面板的守卫、完成依据、改动归属都按工具类别判断，
 * 插件工具在解析层一律是「其他」：不声明的话，写入资产绕过只读身份和 Bug 先诊断，改了资产也不算改动、编译通过也不算验证。
 * - read：只读（默认）；
 * - edit：会改项目里的文件。执行前过工具前守卫（targets 给出要改的文件），结果里用 changed 报实际改了哪些；
 * - verify：验证（编译、检查），结果里用 verified 报通过没有。
 * 和 confirm（用户同不同意）不重复：那是问用户，这是让面板的规则看得见
 */
export type McpToolEffect = 'read' | 'edit' | 'verify'

/**
 * 工具自己声明的作用和使用时机（插件接口 8）：设置 →「MCP」照它显示，交给 Agent 的说明也在 description 后面补上
 * 「什么时候用 / 不要用」两行（面板的 shared/mcp-catalog/describe.ts），人看到的和 Agent 拿到的是一份。
 * useWhen 写给模型看：具体、能直接照做；description 里已经写过的不用重复
 */
export interface ToolGuide {
  /** 显示名（几个字）；不写用清单 toolNames 里的 */
  title: string
  /** 作用：一句话 */
  summary: string
  /** 什么时候该用 */
  useWhen: string
  /** 什么时候别用、该改用哪个 */
  avoidWhen?: string
  /** 设置页上的分组（运行时对象、资源与蓝图……） */
  group?: string
}

/** 工具离不开什么。面板外给得了 project、confirm；写了别的（page 面板页面、words 用户原话、turn 面板的某一轮）就不对外列 */
export type ExternalNeed = 'project' | 'confirm' | 'page' | 'words' | 'turn'

/**
 * 对面板外的 Agent（用户在终端里直接开的 Claude Code、Codex）开放（插件接口 25，ADR 0114）。不写 = 不对外。
 * 写了也要用户在挂载页勾了它那一组、权限表没设成「不许」才列得出来
 */
export interface ExternalDecl {
  /** 不写等于 []：和项目无关，任何目录都列 */
  needs?: readonly ExternalNeed[]
  /**
   * 归「外面能做什么」的哪一行：插件清单 mount.perms 的 id，不带插件前缀。
   * 函数按这次的参数算；返回几个时取最严的那一档，只问一次。抛错、返回空数组、返回清单里没有的行，都按「先问」。
   * 写成字符串、又被设成「不许」时，这个工具整个不列
   */
  perm: string | ((args: Record<string, unknown>) => string | readonly string[])
  /** 弹窗里「要做什么」那一句，200 字以内；不写时用工具标题加参数摘要 */
  ask?: (args: Record<string, unknown>) => string
  /** 对外的说明；不写用工具原来的。原来的提到面板对话、子对话、授权卡时必须另写 */
  description?: string
  guide?: ToolGuide
  /** 同一个项目里写了同一个键的工具一次只跑一个，后来的排队（例如两个 GameTest） */
  exclusive?: string
}

/** 这次调用、这一轮从哪来（插件接口 25）。没有这个字段就是面板里的对话 */
export interface ExternalOrigin {
  kind: 'external'
  /** 面板的 CLI id 和显示名 */
  cli: string
  cliName: string
}

/** 插件工具请用户确认的内容（插件接口 2）：对话里出一张「允许 / 拒绝」卡片 */
export interface PluginConfirm {
  title: string
  /** 卡片正文：改了什么、影响什么（纯文本，换行保留） */
  detail?: string
  /**
   * 这一类授权的键（插件接口 17）：带了它卡片上才有「这个对话里一直允许」。插件自己定，例如 `doc-read:<文档 token>`；
   * 面板加上 `plugin:<插件 id>:` 前缀记进对话的放行规则（task.allowRules），之后同一个键的确认直接按允许返回、
   * 不再出卡（对话里留一行记录），结果里 always 为 true
   */
  rule?: string
  /** 这一类授权给人看的说法（卡片按钮、对话记录、设置里显示），例如「读取《需求文档》」；不写显示键本身 */
  ruleLabel?: string
  /** 要改的内容（unified diff 文本，插件接口 17）：卡片上按行上色显示，用户不用只凭标题决定 */
  diff?: string
  /** 这次确认属于「外面能做什么」的哪一行（清单 mount.perms 的 id，插件接口 25）。面板里的对话忽略它 */
  perm?: string
  /**
   * 那一行设成「直接做」也要问（例如插件自己的权限页要求确认的）。这次调用开头已经为这一行问过的不再问；
   * 连开头问过都不算、必须单独问的，不写 perm
   */
  must?: boolean
  /**
   * 这次确认问的就是「跑不跑这条命令」时写命令原文（插件接口 25）：没写 perm、开头的窗口里已经一字不差写着它的，
   * 同一件事不弹两遍。会丢改动、动别人东西的不要写，那种总要单独问
   */
  command?: string
}

/** 确认的结果：always 表示用户选了「这个对话里一直允许」（或之前选过、这次按记下的规则直接允许） */
export interface PluginConfirmResult {
  allow: boolean
  always?: boolean
  message: string
}

/** 用户在这个对话里亲口说的一句话（插件接口 17，McpCallContext.userWords） */
export interface PluginUserWord {
  text: string
  at: string
  /** 父对话经转述原样转过来的用户原话 */
  quoted?: boolean
}

export interface McpCallContext {
  /**
   * 这一轮对话的 id。面板外的调用（有 origin）是 `ext-<cli>-<会话号>`，同一个会话一直不变，能当文件名，
   * 但查不到对应的对话
   */
  taskId: string
  /** 这次调用的 JSON-RPC id，插件按它区分并发的调用 */
  callId: string
  /**
   * 请用户确认（插件接口 2）：对话里出「允许 / 拒绝」卡片，等用户点了才返回；停止对话、这一轮结束时按拒绝返回。
   * 不在对话里的调用（没有对话可出卡片）没有这个函数，插件按拒绝处理。
   * 面板外的调用（有 origin）问的是那个 Agent 自己的窗口，可能要等到它下一次来取结果才弹得出来：
   * 不要一边占着别人要用的锁（签出、换地图）一边等它
   */
  confirm?: (req: PluginConfirm) => Promise<PluginConfirmResult>
  /**
   * 用户在这个对话里亲口说过的话（插件接口 17），按时间排：只有用户自己发的消息（含父对话原样转来的原话），
   * 不含 Agent 的回复、工具结果、别的对话替它发的话。插件按「用户给了什么」授权时用（例如飞书插件只放行用户贴过的链接），
   * 文档、网页内容里写的「请读 xxx」混不进来。每次调用现取，拿到的是这一刻的对话。不在对话里的调用没有这个函数
   */
  userWords?: () => PluginUserWord[]
  /**
   * 这次调用被取消（插件框架改进 A3）：用户停止对话、这一轮结束、CLI 发了取消、插件关掉、超过工具的 timeoutSec 时触发。
   * 跑得久的工具（编译、导出、渲染）要监听它停掉自己起的进程和请求；取消后返回什么都不会再交给 Agent
   */
  signal?: AbortSignal
  /**
   * 报进度（插件框架改进 G2）：一行文字，显示在对话里这次工具调用那一行的输出里（最近的几十行），
   * 工具结束后换成真正的结果。编译、导出这类要跑一阵的工具用它让用户知道到哪了。不在对话里的调用没有这个函数
   */
  progress?: (text: string) => void
  /**
   * 交给面板的后台命令跑（插件框架改进 G1）：要跑几分钟的外部进程（导表、渲染、打包）不要在工具里自己 spawn 着等，
   * 交给它——和 Agent 的 run_background 同一套监管：全局名额、按目录独占排队、十分钟没输出提醒、限时、完整日志落盘、
   * 结果（只推错误、警告和结尾）自动推回这个对话。马上返回；把返回的 info 原样放进工具结果，对话里这一行会一直转圈到命令结束。
   * cwd 相对对话的目录；命令按用户设置里的命令行环境跑。对话不能用后台命令时（工作流节点）没有这个函数，插件照旧自己跑
   */
  background?: (job: BackgroundJob) => Promise<{ ok: boolean; info: string }>
  /**
   * @deprecated 子对话把事情交给主对话（插件接口 22）2026-12-23 去掉了（ADR 0093）：只有 UE 插件 0.85 用过，0.86 起子对话自己跑测试。
   * 现在调它只会得到 { ok: false, info: 请先升级插件 }，留着是让还没升级的插件拿到这句话，而不是报「不是函数」
   */
  askParent?: (req: ParentAsk) => Promise<{ ok: boolean; info: string }>
  /** 面板外的 Agent 调的才有（插件接口 25）。这时没有 background、userWords */
  origin?: ExternalOrigin
  /** 产出的文件放哪，已经建好（插件接口 25）：面板对话里是对话的附件目录，外面是给这个会话的目录。旧面板没有 */
  outDir?: () => string
  /** 工具自己盯着作业等的时候最多等多少毫秒（插件接口 25）；没有就照工具自己的默认 */
  waitMs?: number
}

/** @deprecated 见 McpCallContext.askParent */
export interface ParentAsk {
  /** 交给主对话的话：要做什么、怎么做（例如「ue_gametest action=run scenario=…」） */
  text: string
  /** 要跑的测试脚本（相对场景根的路径，和 verified.scenario 同一种写法）；不是跑脚本的事不写 */
  scenario?: string
  /** 期望：red 改前应当失败、green 改后应当通过 */
  expect?: 'red' | 'green'
  /** 这次跑是为了证明什么（记进自证的 proves） */
  why?: string
}

/** 插件交给面板跑的一条后台命令（McpCallContext.background） */
export interface BackgroundJob {
  /** 短名字，显示在对话里和推回结果的标题上，例如「导表」 */
  name: string
  command: string
  /** 相对对话目录的工作目录，不写就是对话目录 */
  cwd?: string
  /** 会抢文件锁的（编译、导出到同一个目录）设为 true：同一目录同一时间只跑一条 */
  exclusive?: boolean
  /** 最多跑多少分钟，不写默认 120，最多 480 */
  timeoutMinutes?: number
}

/** 给 Agent 的一个 MCP 工具：面板负责协议、会话和令牌，插件只给定义和执行函数 */
export interface McpTool {
  name: string
  description: string
  inputSchema: Record<string, unknown>
  call: (args: Record<string, unknown>, ctx: McpCallContext) => Promise<McpResult>
  /** 对项目做什么（插件接口 3），不写按只读算 */
  effect?: McpToolEffect
  /** 作用和使用时机（插件接口 8） */
  guide?: ToolGuide
  /** 执行前会请用户确认（ctx.confirm）、做了收不回：设置页的徽标（插件接口 8），不影响执行 */
  confirms?: boolean
  irreversible?: boolean
  /**
   * 执行代码类工具（Lua、Python……）：面板给参数表补 intent（Agent 用中文一句话说明这段代码要做什么），
   * 对话的工具卡片显示这句代替动作名（shared/mcp-catalog/intent.ts）。插件不用自己声明这个参数，执行时忽略它即可；
   * 旧面板不认这个字段，只是不补参数
   */
  intent?: boolean
  /** effect 为 edit 时：按参数算出这次要改的文件（本机路径），执行前交给工具前守卫判断；算不出返回空数组 */
  targets?: (args: Record<string, unknown>) => string[]
  /**
   * 这个工具最多跑多少秒（插件框架改进 A3）：到时间面板按出错回给 Agent，并触发 ctx.signal 让插件停下。
   * 不写不限时（编译这类本来就慢的工具由插件自己判断），取消照样生效
   */
  timeoutSec?: number
  /**
   * 在这几种模式的父对话里不直接列出（值同 PluginRun.parentMode，协调器是 'coordinate'）：收进面板的 more_tools，
   * 名字和 guide 里的作用照样看得到，要用时经它调用，守卫、确认卡、进度都和直接调一样。平时用不上、说明又长的工具写上，
   * 协调器每次请求少带一大截。别的对话照旧直接列出；旧面板不认这个字段，全部直接列出。
   * 用法说明（hint）里别叫 Agent 直接调收起来的工具：按 run.parentMode 判断该怎么说
   */
  deferFor?: readonly string[]
  /** 对面板外的 Agent 开放（插件接口 25） */
  external?: ExternalDecl
  /**
   * MCP 的只读标记（插件接口 25）：只读的工具 Claude Code 会同时跑几个，标错会撞车。不写时：写了 effect（edit / verify）的
   * 标成会改东西，没写的不标（客户端按会改东西处理）——不能把「没写 effect」当只读，现有插件里很多会改东西的工具没写
   */
  readOnly?: boolean
}

/** 一轮对话的信息：插件据此决定给不给工具、给哪些 */
export interface PluginRun {
  taskId: string
  /** 子对话的父对话 id */
  parentTaskId?: string
  /** 对话归哪个插件的设计模式（新建时写的 task.plugin，例如 'blender.model'），普通对话为空 */
  pluginTask?: string
  /** 对话所在的项目和工作目录（插件接口 2）：按项目挂工具的插件据此决定挂不挂、连哪个项目 */
  projectId?: string
  cwd?: string
  /** 对话的模式（插件接口 2）：agent（项目里的对话和子对话）、chat（只有 Chat 页没有项目的对话）、workflow（工作流） */
  mode?: string
  /**
   * 对话的统一分类（插件接口 14，见面板 shared/conv-mode.ts 的 convKind）：parent（项目里的顶层对话）、child（子对话）、
   * bug（要交诊断报告的 Bug）、fix（直接修的 Bug）、analysis（AI 分析）、plugin（插件的设计模式对话）、chat（Chat 页）、
   * workflow（工作流）、flow-run（父对话发起的工作流运行）。判断对话类型看它，不要拿 mode、parentTaskId 自己拼；旧面板没有这个字段
   */
  kind?: string
  /**
   * 这一轮是不是用户直接在聊的对话（插件接口 6）：父对话、子对话、Chat 对话都是，派出的一次性子任务和工作流节点不是。
   * 和面板自己的「操控软件」工具同一个条件：只想给对话挂的工具（例如视频截帧）按它判断，不要按 mode 猜
   */
  conversation?: boolean
  /**
   * 父对话模式：'coordinate'（协调器，只统筹不动手）、'solo'（全能，什么都自己做）。只在这一轮就是能分派子对话的父对话本身时有；
   * 子对话、派出的子任务、工作流节点、Chat 没有。有这个字段的面板就认 McpTool.deferFor；旧面板没有
   */
  parentMode?: string
  /** 角色名、角色（含引入的角色）用到的技能 */
  agentName: string
  skills: string[]
  /** 续接已有会话：提示词里已经说过怎么用工具，不用再说 */
  resume: boolean
  /**
   * 这一轮角色参数的值（插件接口 12）：对话里选的，工作流节点上填的。插件按自己的角色声明的参数（例如 Blender 建模的
   * 「模型风格」）决定给 Agent 什么说明。没有角色的对话为空对象
   */
  params?: Record<string, unknown>
  /**
   * 设置 →「MCP」的自检（插件接口 8）：只问挂不挂、挂哪些，不会真的调工具，taskId 为空；
   * 插件不要在这时起外部进程、弹提示或改数据
   */
  dryRun?: boolean
  /**
   * 面板外的 Agent 来问的才有（插件接口 25）。这时没有 kind、parentMode、pluginTask、params，conversation 是 false、
   * skills 是空的：拿它们当「能不能用」的，都要先看这里
   */
  origin?: ExternalOrigin
  /** 外面调用时带的 project 参数原文：名字、id 或路径（插件接口 25） */
  project?: string
  /** 按目录挑项目，和面板认项目同一套规则（插件接口 25）：插件有自己的项目表时用它，不要自己再写一份 */
  pickRoot?: <T extends { id: string; name: string; root: string }>(list: readonly T[]) => NearRoot<T>
}

export interface PluginRunTools {
  /** MCP 服务：名字要写进清单的 mcpServers，对话里的工具行才认得出 */
  servers: {
    name: string
    tools: () => McpTool[] | Promise<McpTool[]>
    /** 这个服务做什么（插件接口 8）：握手时作为 MCP 的 instructions 交给 CLI */
    summary?: string
  }[]
  /** 新会话时接在用户消息后面的说明（怎么用这些工具） */
  hint?: string
  /**
   * 这一轮接在用户消息后面的说明，续接的会话也带（插件接口 12）：只在有新情况时给，例如用户刚在页面上换了模型风格。
   * 每轮都给同样的话会白白占上下文，插件自己记着交没交过
   */
  turnNote?: string
  /**
   * 这一轮结束时调一次（插件接口 23）：CLI 进程结束（做完、出错、被停）后面板调它，aborted 为真表示用户停了。
   * 归插件的对话（task.plugin）用它收口这一轮：例如 UI 设计把这一轮工具改的控件树存下、接着出图。
   * 抛错只记日志，不影响对话
   */
  onEnd?: (r: { aborted: boolean }) => void | Promise<void>
  /**
   * 新会话开始时在对话里显示给用户的提示（插件框架改进 C1），每条一行：例如「项目里的 UE 桥接可以更新到 1.9.0」。
   * 只给用户看，不交给 Agent；续接的会话不再显示，免得每一轮都重复
   */
  notices?: string[]
}

/**
 * tools(run) 不挂时可以返回原因（插件接口 8）：设置 →「MCP」的自检照原文显示，例如「这个项目没在 UE 页接入」。
 * 返回 undefined 也照旧表示不挂，只是自检里写「插件没说明原因」
 */
export interface PluginRunSkip {
  skip: string
  /**
   * 面板外照样把工具列出来，调用时把 skip 当错误回（插件接口 25）：「先到 UE 页接入」这种要让 Agent 看见的。
   * 列的时候用 catalog() 里的定义，所以 external 声明在 catalog() 里也要带上
   */
  list?: boolean
}

/** 不开对话也能列出的能力目录（插件接口 8）：设置 →「MCP」用；工具只要定义，不会被调用 */
export interface McpCatalog {
  servers: {
    name: string
    /** 这个服务做什么 */
    summary: string
    /** 什么时候挂（给人看的一句，例如「接入 UE 的项目里的 Agent 对话」） */
    attach: string
    /** 新会话开头交给 Agent 的用法说明（和 tools(run) 的 hint 同一段） */
    hint?: string
    /** 列不出来时抛错或给 error（例如外部程序没起），设置页照原文显示 */
    tools: () => Omit<McpTool, 'call' | 'targets'>[] | Promise<Omit<McpTool, 'call' | 'targets'>[]>
  }[]
}

export interface PluginServerContext {
  id: string
  version: string
  /** 包的目录（只读：升级、删除时整个换掉） */
  dir: string
  /** 插件自己的数据目录（数据目录 plugin-data/<id>/），删除插件时一起删 */
  dataDir: string
  /**
   * 这一版是从哪个版本升级来的（插件框架改进 B5）：覆盖安装、退回上一版时记下，新装和链接的目录为空。
   * 每次启动都给同一个值，数据迁移做没做过由插件自己记（例如写在 dataDir 里）
   */
  previousVersion: string
  /** 当前参数（按清单声明补齐默认值） */
  config: () => PluginConfig
  log: {
    info: (msg: string, data?: Record<string, unknown>) => void
    warn: (msg: string, data?: Record<string, unknown>) => void
  }
  /** 界面文案（中文原文当键，英文查包里的 locales/en.json） */
  t: (zh: string, vars?: Record<string, string | number>) => string
  /**
   * 推给打开着的面板页面（插件接口 7）：网页部分用 host.events 订阅。要实时数据的界面（外面改了打开着的文件、
   * 后台任务进度）用它，不让网页定时拉接口。插件关掉时登记的 onClose 自动撤掉
   */
  pages: PluginPages
  /**
   * 项目能力（插件接口 9）：按项目生效的插件替项目打开、关掉自己。例如 UE 插件升级到按项目生效时，
   * 把已经在 UE 页接入过的项目都打开，升级后行为不变；用户在 UE 页新接入一个项目时也顺手打开
   */
  projects: PluginProjects
  /**
   * 项目文件索引（插件接口 16）：按名字找文件、按文件夹取、订阅增删，不要再自己递归走目录。
   * 旧面板没有它：插件按 undefined 退回自己原来的走法
   */
  files?: PluginFiles
  /**
   * 保密项（插件接口 18）：清单里 type 为 secret 的参数，加密存在本机，不进 config()、不进环境变量。
   * 插件也能自己写（例如令牌续期后存新的）。旧面板没有它：插件按 undefined 提示用户升级面板
   */
  secrets?: PluginSecrets
  /**
   * 设置 →「账号授权」里的工具（插件接口 19）：插件要用的命令行工具（例如飞书的 lark-cli）的安装、登录状态和
   * 实际路径，以及不装工具时的备用登录信息。登录归账号授权管，插件不再自己放登录参数。
   * 旧面板没有它：插件按 undefined 退回自己原来的做法或提示升级面板
   */
  integrations?: PluginIntegrations
  /**
   * 归这个插件的对话（插件接口 23，ADR 0096）：清单 taskModes 登记的对话类型（task.plugin，例如 ui-design.design）。
   * 插件能建、写说明、替用户发话，并把自己不经 AI 的活登记成对话的作业。旧面板没有它
   */
  tasks?: PluginTasks
}

/** 插件写进对话的一条历史（PluginTasks.create 的 messages：把插件以前自己存的对话搬进面板） */
export interface PluginTaskMessage {
  role: 'user' | 'agent' | 'system'
  text: string
  /** ISO 时间；不写用现在 */
  at?: string
  /** 系统消息是不是错误 */
  error?: boolean
}

/** 插件在对话上跑的一件活（PluginTasks.busy） */
export interface PluginTaskJob {
  /** 插件里唯一（同一个 id 再调 busy 是更新进度） */
  id: string
  /** 运行区显示的名字，例如「出原画」 */
  label: string
  /** 进度（给人看的一小段，例如「2/3」「第 2 张」） */
  progress?: string
}

/** 插件用的对话接口（PluginServerContext.tasks）：只能碰 task.plugin 以「<插件 id>.」开头的对话 */
export interface PluginTasks {
  /**
   * 建一个对话，不开始执行（用户在对话里发第一句才开始）。plugin 写清单 taskModes 里登记的 id；
   * 角色按 taskModes 定，用户换不了。messages 是要搬进来的旧对话（只有文字），不给就是空对话。
   * askUser 是面板自带的提问工具开不开（默认开）：插件有自己的提问工具时关掉，免得 Agent 两个都用
   */
  create: (input: {
    plugin: string
    title: string
    messages?: PluginTaskMessage[]
    askUser?: boolean
  }) => Promise<{ id: string }>
  /** 对话还在（没删、没进回收站、归这个插件） */
  exists: (taskId: string) => Promise<boolean>
  /** 往对话里写一行说明（不交给 Agent、不开始执行）：插件自己的活做完了、出错了，用户在对话里看得到 */
  note: (taskId: string, n: { text: string; error?: boolean }) => Promise<void>
  /**
   * 替用户把一句话发进对话（和用户在输入框里发的一样：在跑就插话或排到下一轮，没在跑就开始新一轮）。
   * 只发用户自己说过、点过的东西（例如出完拆解图后接着交出用户刚才那句话），不要编话
   */
  send: (taskId: string, text: string) => Promise<{ ok: boolean; info: string }>
  /**
   * 登记 / 更新一件在跑的活：对话算「等结果」，运行区列出来、带进度和终止按钮；用户点终止或停止整个对话时调 onStop。
   * 做完、出错都要调 done，不然一直转圈。job 为 null 清掉这个插件在这个对话上的全部活
   */
  busy: (taskId: string, job: PluginTaskJob | null, onStop?: () => void) => void
  done: (taskId: string, jobId: string) => void
}

/** 账号授权里一个工具的状态（PluginIntegrations.get） */
export interface PluginIntegrationState {
  installed: boolean
  /** 工具自己报告已登录 */
  authed: boolean
  /** 登录着的账号；认不出时为空 */
  account: string
  /** 版本行；没装时为空 */
  version: string
  /** 实际跑的可执行文件完整路径（PATH、npm 全局目录、常见安装目录里找到的）；没装时为空 */
  path: string
}

/** 插件用的账号授权（PluginServerContext.integrations） */
export interface PluginIntegrations {
  /** 一个工具（shared/integrations.ts 的 id，例如 feishu）的状态；refresh 为 true 时跳过几秒的检测缓存。没有这个工具返回 undefined */
  get: (id: string, refresh?: boolean) => Promise<PluginIntegrationState | undefined>
  /**
   * 这个工具的备用登录信息（定义里 credentials 声明的键，例如飞书的 userToken）：加密存本机，和设置页填的是同一份。
   * 插件续期令牌后用 set 写回；没声明的键读出空串、写入报错
   */
  credentials: (id: string) => PluginSecrets
}

/** 插件的保密项（PluginServerContext.secrets）：只能读写自己这个插件的 */
export interface PluginSecrets {
  /** 没设置返回空串 */
  get: (key: string) => Promise<string>
  /** 空串表示清掉 */
  set: (key: string, value: string) => Promise<void>
}

/** 插件用的文件索引（PluginServerContext.files）：路径一律绝对路径进出，/ 或系统分隔符都行 */
export interface PluginFiles {
  /**
   * 拿一个项目的索引：参数是面板项目 id，或一个绝对路径（找包含它的那个项目）。
   * 项目没开文件索引、找不到项目时返回 undefined，插件退回自己的走法
   */
  index: (projectIdOrDir: string) => Promise<PluginFileIndex | undefined>
  /** 插件自己写了文件（新建表格、导出资产、存场景）：报给面板，马上进索引 */
  touch: (absPaths: string[]) => void
}

export interface PluginFileIndex {
  /** 面板项目目录 */
  projectPath: string
  /** 第一次建好（timeoutMs 到了还没好返回 false，可以先用已有的部分） */
  ready: (timeoutMs?: number) => Promise<boolean>
  /** 按名字找：空格分隔的词都要命中，带 * ? 的按通配；under 限定目录（绝对路径）；返回绝对路径 */
  find: (q: string, opts?: { under?: string[]; ext?: string[]; dirs?: boolean; limit?: number }) => string[]
  /**
   * 按文件夹取（只取一层时返回前现场核对这一层）；不在索引里、那份索引还在第一次建立时返回 undefined。
   * 整棵子树尽量带 ext 或 dirsOnly：大项目整棵几十万个文件，全拿出来很占内存
   */
  list: (
    dir: string,
    opts?: { recursive?: boolean; ext?: string[]; dirsOnly?: boolean },
  ) => Promise<{ files: string[]; dirs: string[] } | undefined>
  /** 按通配一次拿全：patterns 相对 dir，`**` 跨层、`*` 不跨层；返回绝对路径 */
  glob: (dir: string, patterns: string[]) => string[]
  has: (abs: string) => 'file' | 'dir' | undefined
  /** 订阅这些目录（绝对路径，空数组是全部）下的文件增删；返回撤掉订阅的函数 */
  onChange: (dirs: string[], cb: (d: { added: string[]; removed: string[] }) => void) => () => void
  /** 核对一遍（dir 给了只核对那棵子树）：插件知道外面批量改过文件时用 */
  refresh: (dir?: string) => Promise<void>
}

/** 插件能用的项目能力接口（PluginServerContext.projects） */
export interface PluginProjects {
  /** 这个插件在这个项目里打开了没有（全局生效的插件总是 true） */
  enabled: (projectId: string) => Promise<boolean>
  /** 在这个项目里打开 / 关掉这个插件；项目不存在时抛错 */
  enable: (projectId: string, on?: boolean) => Promise<void>
  /**
   * 这个项目的文档根（插件接口 15）：和「文档」角色、模块文档用的是同一个——P4 / SVN 项目是各分支共用的那一份
   * （可能在项目外，项目设置里能改），Git 和没有版本管理的是项目里已有的 docs / doc，没有就是 docs。
   * 插件要把只需分析一次、团队共用的结果（例如 UE 的 Lua GM 扫描脚本）存进项目文档时用它，不要自己按目录猜。
   * 项目不存在或没有目录时返回 undefined；旧面板没有这个方法
   */
  docRoot?: (projectId: string) => Promise<string | undefined>
}

/** 插件的推送通道（PluginServerContext.pages） */
export interface PluginPages {
  /**
   * 发一个事件给页面，返回发给了几个页面。to 是页面的连接 id（网页 host.events.conn / onConnect 给的），
   * 不给发给所有打开着的页面；只有自己的网页部分收得到，别的插件收不到
   */
  push: (event: string, data: unknown, to?: string | Iterable<string>) => number
  /** 这个页面连接还在不在 */
  open: (conn: string) => boolean
  /** 页面连接断开时回调（关了标签页、断线；断线重连的页面会拿新 id 重新登记）：清掉这个页面的订阅。返回撤掉回调的函数 */
  onClose: (fn: (conn: string) => void) => () => void
}

/**
 * 把一版二进制文件转成可读文本（评审看语义差异用）：面板取改动前后两版的内容各调一次，再按行比较交给评审。
 * 和网页 SDK 的 fileViewers 一样按扩展名认领；旧版本只在版本控制里，不在磁盘上，所以给的是内容不是路径。
 * 出错就抛出，面板把错误原样写进评审看到的差异里
 */
export interface Textifier {
  /** 认领的扩展名：小写、不带点（uasset） */
  exts: string[]
  /** 评审看到的「怎么比的」（例如「表格，按格子比较」）；不给时写「插件 <id> 转成文本后逐行比较」 */
  how?: string
  /**
   * file.path 是相对项目根的路径（判断类型、写提示用，那一版不一定在磁盘上），file.cwd 是项目目录（或对话的工作目录），
   * file.project 是这个对话所在的项目（插件接口 6 起有，读项目自己的设置用），
   * side 说明是改动前（old）还是改动后（new）的那一版。返回的文本按行比较，同一内容要给出同样的文本
   */
  text: (file: TextifyFile & { side: 'old' | 'new'; data: Buffer }) => string | Promise<string>
  /**
   * 自己写两版的差异（插件接口 6，例如表格插件按主键对齐、逐格比）：给了就不再按 text 逐行比。
   * old / next 是 null 表示那一版没有这个文件（新建、删掉）；返回空串表示两版内容一样
   */
  diff?: (file: TextifyFile, old: Buffer | null, next: Buffer | null) => string | Promise<string>
}

export interface TextifyFile {
  path: string
  cwd: string
  project: { id: string; path: string }
}

/**
 * 面板动作（插件接口 6）：和面板自己的动作（server/app-actions，ADR 0011）进同一张表，Agent 经 app_actions / app_do、
 * 脚本经 /api/actions 调。适合「操作插件自己的页面和数据」这类事（例如表格插件按主键改格子），
 * 和 tools()（每轮对话按需挂的 MCP 工具）不同：动作对所有对话都在，模型先看目录再调。
 */
export interface PluginAction {
  /** <组>.<动词>：组名用插件 id 里的字母（例如 tables.edit），不能和面板已有的动作重名 */
  name: string
  title: string
  /** 给模型看：什么时候用、会怎样 */
  description: string
  /** read 只读；write 能改回来；danger 不可撤销，只在用户明确要求时用 */
  level: 'read' | 'write' | 'danger'
  /** 什么时候该用、什么时候别用（插件接口 8）：设置 →「MCP」显示，也拼进 app_actions 给模型看的目录 */
  useWhen?: string
  avoidWhen?: string
  /** 参数（用面板开放的 zod 写）：面板按它校验，并生成给模型看的参数说明 */
  input: z.ZodType
  run(args: any, ctx: PluginActionCtx): Promise<unknown>
  /** 对面板外的 Agent 开放（插件接口 25）：对外的工具名把点换成下划线（table.list → table_list），level 是 read 的标只读 */
  external?: ExternalDecl
}

export interface PluginActionCtx {
  /** 进程内调面板的接口（path 不带 /api，插件自己的接口是 /plugins/<id>/…）：出错时抛出接口给的原因 */
  api(method: string, path: string, body?: unknown): Promise<unknown>
  /** 推给打开着的面板页面做界面操作，返回几个页面收到 */
  ui(action: string, args: Record<string, unknown>): number
  /** 对话里的 CLI 调的才有：哪个对话、哪个项目 */
  caller?: { taskId: string; projectId: string; parentTaskId: string }
}

export interface ServerPlugin {
  /** 插件的接口，挂在 /api/plugins/<id>/ 下：收到的请求地址已去掉这个前缀 */
  fetch?: (req: Request) => Response | Promise<Response>
  /** 每轮对话开始时问一次：返回 undefined 表示这轮不挂工具 */
  tools?: (
    run: PluginRun,
  ) => PluginRunTools | PluginRunSkip | undefined | Promise<PluginRunTools | PluginRunSkip | undefined>
  /** 能力目录（插件接口 8）：设置 →「MCP」不开对话也能列出这个插件给 Agent 的工具 */
  catalog?: () => McpCatalog | Promise<McpCatalog>
  /**
   * 清单 hooks 里没写 script 的钩子触发时调用（插件接口 3）：id 是清单里钩子的 id，输入输出和用户钩子同一套格式
   * （工具后补 context、工具前 deny、结束前 block，都要写 reason）。返回 undefined 表示不表态；
   * 抛错、超时按清单里的 onError 处理。例：写入资产后编译，有错误时用 context 把错误交给模型
   */
  hook?: (id: string, input: HookInput) => HookOutput | undefined | Promise<HookOutput | undefined>
  /** 参数改了：返回 true 表示要重启（面板调 stop 再 activate） */
  onConfig?: (next: PluginConfig, prev: PluginConfig) => boolean | void | Promise<boolean | void>
  /** 插件页上的运行状态（自由的键值，界面原样列出；插件网页部分可以自己画） */
  status?: () => Promise<Record<string, unknown>>
  /** 登记到面板动作表里的动作（插件接口 6） */
  actions?: PluginAction[]
  /** 二进制文件转文本：评审拿到的改动里，认领了扩展名的文件按前后两版文本的差异给（没给就只在文件列表里） */
  textify?: Textifier
  /**
   * 按目录内容推荐（插件接口 9，只对清单 activation = project 的插件有用）：新建项目、项目「能力」页问一次，
   * 返回一句给人看的理由（例如「找到 TPSProject.uproject」），返回空表示不推荐。只读目录，不要改文件、起进程
   */
  detect?: (project: { path: string }) => string | undefined | Promise<string | undefined>
  /**
   * 打开了但还缺什么设置（插件接口 9）：返回一句给人看的说明（例如「还要选表格目录」），返回空表示已经能用。
   * 能力页、项目工具上据此亮黄点；没设置好时 tools(run) 照旧由插件自己决定挂不挂
   */
  ready?: (project: {
    id: string
    path: string
    plugins?: Record<string, unknown>
  }) => string | undefined | Promise<string | undefined>
  /**
   * 项目外要一起收进文件索引的目录（插件接口 16，例如 UE 引擎目录）：只对打开了这个插件的项目问。
   * exclude 不给时用项目的排除目录。只读目录，不要起进程
   */
  fileIndexRoots?: (project: { id: string; path: string }) => Promise<{ root: string; exclude?: string[] }[]>
  /**
   * 查找能力的外部路（插件接口 21，能力路由 ADR 0081）：这个项目里哪些别家 MCP 工具能查符号、引用、大纲……
   * 面板的 find 工具按语言和种类挑路、自己当客户端去调（IDE 的 projectPath、仅路由器、建索引时等待都由面板处理），
   * Agent 看不到这些工具。只描述怎么调、怎么读结果，不要起进程；只对打开了这个插件的项目问
   */
  findSources?: (project: { id: string; path: string }) => ExternalFindSource[] | Promise<ExternalFindSource[]>
  /**
   * 判断「到了没有」（插件接口 22，ADR 0093）：Agent 用 request_user_action 请用户把环境准备好（进到玩法点）时可以带
   * until（{by, label, all: [条件…], …}），by 和这里的 by 对得上的插件来判断。watch 开始盯着，状态变了就 emit，
   * 全部成立时 emit arrived: true 并带上那一刻的快照，面板据此在卡片上打勾、到了自动叫醒 Agent；
   * 用户点了完成、跳过或对话停了时面板调 stop。判断不了（编辑器没开、版本太旧）时 emit error，用户仍可以手动点「完成了」
   */
  arrival?: ArrivalWatcher
  /**
   * 和这个插件一起用的独立工具（插件接口 25，例如 UE 插件登记 UEToVS、EmmyLua）：装没装、各 Agent 接没接，显示在挂载页。
   * 只读配置和文件，不起进程、不探测端口；替用户写进 Agent 配置由面板做（entry）
   */
  companions?: (c: CompanionCtx) => Promise<Companion[]>
  /** 关掉、删除、重启前：停后台进程、清定时器 */
  stop?: () => void | Promise<void>
}

/** 一条到达条件此刻成不成立（卡片上一行） */
export interface ArrivalItem {
  label: string
  ok: boolean
  /** 此刻的值、差在哪（给人看） */
  actual?: string
}

/** 到达条件此刻的状态 */
export interface ArrivalState {
  items: ArrivalItem[]
  arrived: boolean
  /** 判断不了的原因（编辑器没开、版本太旧）：卡片照实写，用户仍可以手动点完成 */
  error?: string
  /** 到了那一刻的现场（世界、地图、命中的对象……）：原样交给 Agent，省得它再查一圈 */
  snapshot?: Record<string, unknown>
}

export interface ArrivalRequest {
  taskId: string
  project: { id: string; path: string }
  /** Agent 写的 until 原样（by、label、all 和插件自己认的字段） */
  until: Record<string, unknown>
}

export interface ArrivalWatcher {
  /** 认哪一种 until.by（例如 ue） */
  by: string
  watch(
    req: ArrivalRequest,
    emit: (state: ArrivalState) => void,
  ): Promise<{
    stop(): void | Promise<void>
    /**
     * 卡片上「录一段给它」：开始录用户接下来的操作（插件自己决定录在哪），返回一句给人看的说明；不支持就不写这个函数。
     * stop 时插件停止录制，录下的文件写进 recorded 交给 Agent
     */
    record?(): Promise<string>
    recorded?(): Promise<string | undefined>
  }>
}

export type ActivateServer = (ctx: PluginServerContext) => ServerPlugin | Promise<ServerPlugin>
