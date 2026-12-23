/**
 * 工具网关（ADR 0084）：每一次工具调用在 tool.before / tool.after 都先过面板，面板认出这是什么调用（./classify.ts）、
 * 归哪个能力（shared/capability-router/capabilities.ts），按原来的守卫和钩子放行或拒绝，并记一条调用记录。
 * 网关自己不改任何一次调用；改完文件后面板自己跑的校验（ADR 0086）也记在这里。前后端共用的形状，服务端在 server/tool-gateway/
 */
import { z } from 'zod'
import { VerifyRun } from './verify/types.ts'

/** 统一的调用类别：由 CLI 定义的 hooks.toolNames 归类，面板工具、别家 MCP 工具另认 */
export const CALL_KINDS = ['read', 'edit', 'shell', 'mcp', 'panel', 'other'] as const
export type CallKind = (typeof CALL_KINDS)[number]

/** 命令类别（./commands.ts 的注册表，一个类别一行）：拿不准的不归类 */
export const COMMAND_CATEGORIES = ['search', 'lint', 'test', 'build', 'vcs', 'read', 'long'] as const
export type CommandCategory = (typeof COMMAND_CATEGORIES)[number]

/** 一条 shell 命令认出来的样子 */
export interface ParsedCommand {
  /** 真正运行的程序名（复用 shared/custom-tools/match.ts 的 programOf，拿不准时退回段首程序名） */
  program: string
  category?: CommandCategory
  /** 管道、&&、; 拆成几段 */
  segments: number
}

/** 网关认出来的一次调用（设计稿 7.1） */
export interface ToolCall {
  cli: string
  /** CLI 里的工具名 */
  tool: string
  kind: CallKind
  input: Record<string, unknown>
  paths: string[]
  /** shell 才有 */
  command?: ParsedCommand
  /** CLI 自带的搜索工具（定义里 hooks.searchTools 登记的 Grep / Glob 这类） */
  search?: boolean
  /** mcp 才有：服务名和去掉前缀的工具名 */
  server?: string
  mcpTool?: string
  /** 经面板代理的外部工具（Agent 通过 more_tools 调的，ADR 0085） */
  proxied?: boolean
  /** 面板工具去掉前缀的名字 */
  panel?: string
}

/** 这次调用放行还是被拒绝（守卫、用户钩子拒绝的）：网关自己不拒绝、也不改 */
export const GATEWAY_DECISIONS = ['pass', 'deny'] as const
export type GatewayDecision = (typeof GATEWAY_DECISIONS)[number]

/** 能力（能力路由的 CapabilityId，shared/capability-router/types.ts 的同一份清单） */
export const CAPABILITY_IDS = ['find', 'verify', 'read-asset', 'apply'] as const

/**
 * 网关开不开：off 不装钩子，不记录、改完也不自动校验；observe 开着（默认）。
 * 以前还有 enforce（改道）和按项目单独设的模式，2026-12-23 删掉了（ADR 0084 文末）：存着 enforce 的读成 observe
 */
export const GATEWAY_MODES = ['off', 'observe'] as const
export type GatewayMode = (typeof GATEWAY_MODES)[number]
export const DEFAULT_GATEWAY_MODE: GatewayMode = 'observe'

/** 数据目录 hooks.json 里网关这一段（和内置钩子的开关存在一起，见 shared/hooks/defs.ts 的 HooksData） */
export const GatewaySettings = z.object({
  mode: z.enum(GATEWAY_MODES).catch(DEFAULT_GATEWAY_MODE).default(DEFAULT_GATEWAY_MODE),
  /** 外部 MCP 服务改由面板代理（ADR 0085）：默认开，关掉时外部服务照旧直接挂在 CLI 上 */
  mcpProxy: z.boolean().default(true),
})
export type GatewaySettings = z.infer<typeof GatewaySettings>

/** 调用记录的一条（CallLog）：工具前建、工具后补上执行结果 */
export const CallRecord = z.object({
  id: z.string(),
  /** 工具前到达面板的时间（毫秒） */
  at: z.number(),
  projectId: z.string(),
  taskId: z.string(),
  /** 对话标题（记录时的） */
  taskTitle: z.string(),
  /** 同一次 CLI 调用（一轮）的编号：「本可以并行」只在同一轮里比 */
  turn: z.string(),
  cli: z.string(),
  tool: z.string(),
  kind: z.enum(CALL_KINDS),
  /** 命令或路径（截短） */
  summary: z.string(),
  /** 外部 MCP 工具：服务名、工具名；proxied 是经面板代理调的（ADR 0085），没有是 CLI 直接调的 */
  mcp: z.object({ server: z.string(), tool: z.string(), proxied: z.boolean().optional() }).optional(),
  /** 原调用的输入（JSON，截短），点开一行时看 */
  input: z.string(),
  category: z.enum(COMMAND_CATEGORIES).optional(),
  segments: z.number().optional(),
  /** 这次调用归哪个能力（直接调 find、request_build 也算），筛选用 */
  capability: z.enum(CAPABILITY_IDS).optional(),
  decision: z.enum(GATEWAY_DECISIONS),
  /** 哪个守卫或钩子拒绝的（builtin:<id> 或用户钩子 id） */
  denyBy: z.string().optional(),
  /** 这次补充说明来自哪些钩子（builtin:<id> 或用户钩子 id）和字数 */
  pushes: z.array(z.object({ id: z.string(), chars: z.number() })).optional(),
  /** 这次调用前后新推的技能 */
  skills: z.array(z.object({ skill: z.string(), chars: z.number(), tokens: z.number() })).optional(),
  /** 网关自己多花的时间（认调用、记录；毫秒，两位小数） */
  ms: z.number(),
  /** 整个工具前回答（守卫、推送、用户钩子，加上网关自己）用时 */
  hookMs: z.number().optional(),
  /** 工具前到工具后：工具执行用时（含 CLI 自己的开销）；没收到工具后时没有 */
  durMs: z.number().optional(),
  failed: z.boolean().optional(),
  /** 只读调用（读文件、搜索、只读命令、面板的查找类工具，见 classify.ts 的 readOnlyCall） */
  readOnly: z.boolean().optional(),
  /** 本可以并行：同一轮里上一次只读调用结束后才发这一次，中间没有改文件或跑别的命令 */
  serial: z.boolean().optional(),
  /** 网关自己出错（已放行） */
  error: z.string().optional(),
  /** 改完文件后面板自己跑的那次校验（ADR 0086）：单独一行，不是 Agent 发起的 */
  verify: VerifyRun.optional(),
})
export type CallRecord = z.infer<typeof CallRecord>
