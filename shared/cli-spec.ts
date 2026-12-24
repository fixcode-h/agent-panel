/**
 * CLI 的配置文件格式。新增一种 CLI 只要写一份 JSON（格式见 docs/cli-config.md）：
 * 内置的放在 shared/clis/ 下并在 shared/clis.ts 里引入；用户自己加的放在数据目录的 config/clis/ 下，启动时读取。
 *
 * 配置描述的是「怎么调」：命令、参数怎么拼、输出的每种事件对应面板的什么、支持哪些能力（插话、压缩、分叉……），
 * 以及 Skill、自定义命令、项目说明文件在哪。面板的代码按这些能力走，不再按 CLI 的名字分支。
 */
import { z } from 'zod'
import type { BuildOptions, CliDefinition, ModelTier } from './clis.ts'
import { getLang, t } from './i18n.ts'
import { CliAuth } from './accounts.ts'
import { CliContextBase } from './context-breakdown.ts'
import { HooksSpec } from './hooks/index.ts'
import { CliTakeover, DEFAULT_TAKEOVER } from './tool-gateway/takeover-spec.ts'
import { CliTrust } from './cli/trust.ts'
import { CliMount } from './mounts/pointer-schema.ts'
import { GalleryOverlap, GallerySpec } from './cli/gallery.ts'
import { ConfigSetting } from './cli/config-settings.ts'
import { CommandsQuery, HandledReply } from './cli/commands-query.ts'
import { ArgRule } from './arg-rule.ts'
import { versionAtLeast } from './hooks/index.ts'
import { ChangelogSpec } from './package-changelog.ts'
import { BuiltinExtensions, LocalPackages, PackageResources } from './package-config.ts'

/**
 * 会话中途能不能换模型：true 随便换（Pi 自己转换历史），`sameApi` 只在同一个接口里换时接得上，false 接不上。
 * 接不上的开新会话、带上之前对话的文字
 */
export const ModelSwitch = z.union([z.boolean(), z.literal('sameApi')])
export type ModelSwitch = z.infer<typeof ModelSwitch>

const Tier = z.object({ model: z.string().default(''), effort: z.string().default('') })

/**
 * 输出里的一种事件：when 里的字段都相等时，按 emit 产生面板的事件（按顺序找第一条对上的）。
 * emit 里的值：「$.a.b」取事件里的字段，「$.status == success」「$.x != y」比较，其余是字面值
 */
export const EventRule = z.object({
  when: z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()])),
  emit: z.array(z.record(z.string(), z.unknown()).and(z.object({ type: z.string() }))),
})
export type EventRule = z.infer<typeof EventRule>

export const OutputSpec = z.object({
  /** 一行一个 JSON 事件 */
  format: z.literal('ndjson').default('ndjson'),
  events: z.array(EventRule),
})
export type OutputSpec = z.infer<typeof OutputSpec>

/**
 * 按开关注入的额外扩展（例如 Pi 的联网搜索）：只有设置里的开关 opt.<option> 打开时才写文件、加参数。
 * 关着时文件根本不写，CLI 也就不会注册这些工具；能力写在 CLI 定义里，代码不按 CLI 名字分支
 */
export const McpExtra = z.object({
  /** build options 里的开关 id：opt.<id> 为 true 时才注入 */
  option: z.string(),
  args: z.array(z.string()).default([]),
  files: z.record(z.string(), z.unknown()).default({}),
})
export type McpExtra = z.infer<typeof McpExtra>

export const McpSpec = z.object({
  args: z.array(z.string()).default([]),
  files: z.record(z.string(), z.unknown()).default({}),
  /**
   * 扩展脚本里可以填的变量（例如 Pi 桥接的 {stepTimeout} / {attempts}）：生产值写在这里，脚本不自己写死。
   * 测试调用 mcpConfig 时传覆盖值换成小值，不用真等到生产的秒数
   */
  vars: z.record(z.string(), z.union([z.string(), z.number()])).default({}),
  /** 按设置开关才注入的扩展（见 mcpExtras）；不写表示这个 CLI 没有这类扩展 */
  extras: z.array(McpExtra).default([]),
})
export type McpSpec = z.infer<typeof McpSpec>

/**
 * 启动新会话前探测项目里配的远程 MCP（见 server/exec/mcp-probe.ts）：有的 CLI 第一轮前要等所有 MCP 握手，
 * 一个卡住的服务（例如编辑器主线程忙着的 Unreal 插件）能让首字晚几十秒。探测和启动同时进行、不拖慢启动，
 * 只是连不上或不响应时在对话里写一行警告，告诉用户第一轮为什么慢、为什么少了它的工具
 */
export const McpProbe = z.object({
  /** CLI 自己读的项目 MCP 配置（相对项目根的 JSON 文件） */
  files: z.array(z.string()).default([]),
  /** 文件里放工具表的键 */
  key: z.string().default('mcpServers'),
  /** CLI 第一轮最多等 MCP 多少毫秒的环境变量（默认值写在定义的 env 里）：警告里按实际值说等了几秒 */
  waitEnv: z.string().optional(),
  /** 多久没响应算卡住 */
  timeoutMs: z.number().int().positive().default(2000),
})
export type McpProbe = z.infer<typeof McpProbe>

/**
 * 用户自己装的 MCP 工具存在 CLI 的哪个配置文件里、怎么写：面板的「MCP 工具」页按这个读写。
 * 不写表示这个 CLI 的 MCP 配置不归面板管
 */
export const McpStore = z.object({
  /** 配置文件，~ 开头，可以用 ${ENV:-默认值} */
  file: z.string(),
  format: z.enum(['json', 'toml']),
  /** json 里放工具表的键（toml 固定是 mcp_servers） */
  key: z.string().default('mcpServers'),
  /** 远程（HTTP）工具的地址写在哪个字段 */
  urlKey: z.string().default('url'),
  /** 远程工具要不要写 type；stdio 的要不要写 type: "stdio" */
  remoteType: z.string().default(''),
  stdioType: z.boolean().default(false),
  /** 上面那个 type 写在哪个字段（Command Code 的文件里叫 transport） */
  typeKey: z.string().default('type'),
  /**
   * 手动安装用的命令（用户 2026-12-06「MCP 页提供手动安装」）：面板外装一个 stdio 工具时给用户复制的一行。
   * {bin} 是 CLI 的命令，{name} 是条目名，{env} 是每个环境变量按 env 模板拼好的一串，{cmd} 是启动命令和参数。
   * 不写表示这个 CLI 没有加 MCP 的命令，只给配置文件片段
   */
  manual: z.object({ stdio: z.string(), env: z.string() }).optional(),
  /** 请求头写在哪个字段 */
  headersKey: z.string().default('headers'),
  /**
   * 这个 CLI 在全局配置里按项目目录另存的工具表（只有 json）：root[projectTable][项目目录][key]。
   * 例如 Claude Code 的 local scope 存在 ~/.claude.json 的 projects 下。面板只读它，项目 MCP 页列为可导入，
   * 不自动导入（用户定：自动导入只管项目目录里的文件）。不写表示这个 CLI 没有这种存法
   */
  projectTable: z.string().optional(),
  /**
   * 这一轮不要全局配置里的某一条时加的参数（{name} 是条目名）：插件写给面板外用的入口（shared/mcp-library/plugin-entry.ts），
   * 面板对话已经直接挂着同一套工具，再起一份就成了两套。入口的程序看到 AGENT_PANEL_RUN 会自己不给工具，
   * 但有的 CLI 起 MCP 服务时清空环境变量，它看不到，要在启动参数里关掉。不写表示这个 CLI 会把环境变量传下去。
   * 只能用在它自己配置里确实有的条目上：Codex 对不存在的条目只写 enabled=false 会报错起不来，
   * 连 command 一起给又会弄坏远程地址的条目（「url is not supported for stdio」，0.180 实测）
   */
  offArgs: z.array(z.string()).optional(),
  /**
   * 「按项目」的 MCP 工具每轮怎么交给 CLI（设计稿 Agent侧栏与项目管理重设计 6.2，见 shared/mcp-library/inject.ts）：
   * 条目的写法（字段名、type）和上面写进全局配置的一样，只是改成这一轮的参数。不写表示这个 CLI 还不能按项目，
   * 「按项目」的条目对它退回全局写入，界面上注明
   */
  inject: z
    .object({
      /**
       * json：所有条目合成一段 { [key]: { 名字: 条目 } }，填进 args 的 {json}，整段参数只加一次；
       * toml：每个条目的每个字段单独一组 args，{key} 是 key.名字.字段，{value} 是 TOML 写法的值；
       * file：CLI 只能从文件读（Pi 的扩展）时，把 content 写成这一轮临时目录里的 file，args 的 {file} 是它的路径；
       *   content 里的 {servers} 换成 { 名字: 条目 } 的 JSON
       */
      format: z.enum(['json', 'toml', 'file']),
      args: z.array(z.string()).min(1),
      /** format = file 时的文件名和内容模板 */
      file: z.string().default(''),
      content: z.string().default(''),
      /**
       * 这个 CLI 以前不能在启动时带、面板把库里的条目退回写进了它自己的配置：升级后把和库里同名且内容一样的那份清一次
       * （server/cli/legacy-cleanup.ts）
       */
      fallbackCleanup: z.boolean().default(false),
      /** 为什么这样带（依据），只给人看 */
      why: z.string().default(''),
    })
    .optional(),
})
export type McpStore = z.infer<typeof McpStore>

/**
 * 每轮带上的技能（角色自带的、每个对话都带的、项目能力里打开的「按项目」技能，ADR 0083）：面板把这一轮要带的技能放进
 * 数据目录里这个项目、这个 CLI、这组技能自己的目录（{root}/{subdir}/<名字>/SKILL.md），再按这里告诉 CLI。
 * 其余技能不带，由面板按情境推正文。
 * args 是加的启动参数，rpc 是走协议的 CLI 开会话前发的请求；{root}、{dir}（= {root}/{subdir}）换成实际路径。
 * 不写表示这个 CLI 不能按会话加载技能：面板改成在提示里列出这些技能的路径，让它需要时自己读
 */
export const RunSkills = z.object({
  subdir: z.string().default(''),
  args: z.array(z.string()).default([]),
  rpc: z.object({ method: z.string(), params: z.unknown() }).optional(),
  /**
   * CLI 把收到的技能列进自己的系统提示词（Pi 的 <skills>）：用户点名的技能每句话不一样，交给它系统提示词就跟着变、
   * 缓存整段重算。true 时点名的不交给 CLI，只在这一轮的消息里写明 SKILL.md 在哪、让它去读
   */
  inSystemPrompt: z.boolean().default(false),
})
export type RunSkills = z.infer<typeof RunSkills>

/**
 * 扩展包（例如 Pi 的 pi install）：已装的从配置文件 file 的 key 数组里读（每项是来源字符串，或带 source 字段的对象），
 * 装、删、更新跑 CLI 自己的命令，{source} 是包的来源。相对路径的来源按配置文件所在目录换成绝对路径再交给命令
 */
export const CliPackages = z.object({
  file: z.string(),
  key: z.string().default('packages'),
  install: z.array(z.string()).min(1),
  remove: z.array(z.string()).min(1),
  /** 更新一个；updateAll 更新全部 */
  update: z.array(z.string()).optional(),
  updateAll: z.array(z.string()).optional(),
  /** 输入框的示例 */
  placeholder: z.string().default(''),
  /**
   * 装、删、更新时额外的环境变量，盖过设置开关带的：开关管的是执行时的行为，装包是用户自己点的。
   * 例如 Pi 的「离线运行」带 PI_OFFLINE=1，pi update 在离线模式下什么都不做、照样退出码 0，这里清掉它
   */
  env: z.record(z.string(), z.string()).default({}),
  /**
   * 设置页列出来的推荐包，一键安装；第一项是最该装的（Pi 是联网搜索）。
   * name、desc 是界面文案，按 i18n 翻译；note 写装完还要做什么（要密钥、要在终端里配置），没有就不写
   */
  recommended: z
    .array(
      z.object({
        source: z.string(),
        name: z.string(),
        desc: z.string(),
        note: z.string().default(''),
        /** 介绍页（npm / GitHub），界面上点名字打开 */
        url: z.string().default(''),
      }),
    )
    .default([]),
  /** 插件市场（ADR 0050，见 shared/cli/gallery.ts）：从 npm 按关键词浏览；不写就没有「浏览」页签 */
  gallery: GallerySpec.optional(),
  /** 和面板自己的功能重复的包：市场里的卡片上写一句，不隐藏 */
  overlaps: z.array(GalleryOverlap).default([]),
  /** npm 来源的包装在哪（node_modules 目录）：读已装的版本；不写就不显示版本 */
  npmRoot: z.string().default(''),
  /** git 来源的包装在哪（下面按 主机/路径 分目录）：读版本和更新说明 */
  gitRoot: z.string().default(''),
  /** 包里的更新说明在哪（见 shared/package-changelog.ts）；不写就没有「更新说明」 */
  changelog: ChangelogSpec.optional(),
  /** 一个包里按类型开关资源（见 shared/package-config.ts）；不写就没有「资源」开关 */
  resources: PackageResources.optional(),
  /** CLI 自带、默认加载的扩展的开关（见 shared/package-config.ts） */
  builtins: BuiltinExtensions.optional(),
  /** 装到项目里（见 shared/package-config.ts）；不写项目设置里就没有「这个项目的插件」 */
  local: LocalPackages.optional(),
  /** 只在这一次运行加载一个包、不写进配置的参数（Pi：-e {source}）：角色级插件用（见 shared/role-plugins.ts）；不写就不能按角色加载 */
  oneOff: z.array(z.string()).default([]),
})
export type CliPackages = z.infer<typeof CliPackages>
/** 已装的一个包：source 是配置里写的，target 是交给命令用的（相对路径换成了绝对路径），version 是装着的版本（读得到时） */
export interface InstalledPackage {
  source: string
  target: string
  version?: string
}

/** npm 来源（npm:名字@版本）里的包名，不是 npm 来源时为空 */
export function npmName(source: string): string {
  return /^npm:(@[^/@\s]+\/[^@\s]+|[^@\s]+)(@.*)?$/.exec(source.trim())?.[1] ?? ''
}

/**
 * 包的来源去掉版本号后的样子，用来判断推荐的包装没装：用户可能装的是 npm:x@1.2.0 或 git:…@v1，
 * 和推荐里写的 npm:x 是同一个包。npm 的作用域包名自己带 @（npm:@scope/x），只去掉名字后面那段
 */
export function packageIdentity(source: string): string {
  const s = source.trim()
  const npm = /^npm:(@[^/@\s]+\/[^@\s]+|[^@\s]+)(@.*)?$/.exec(s)
  if (npm) return `npm:${npm[1].toLowerCase()}`
  const git = /^(git:|https?:\/\/)(.+?)(\.git)?(@[^/@]*)?\/?$/i.exec(s)
  if (git) return `git:${git[2].toLowerCase()}`
  return s
}

/**
 * 常驻协议里的一条消息：JSON-RPC 写 method + params，按 type 区分的记录流写 record。
 * 里面的字符串可以用 {input}、{text}、{model}、{resume}、{maxTurns} 这些占位；
 * 整条就是占位、运行时又没有值时，这个字段直接不传（例如没设置回合上限时的 maxTurns）。
 */
export const RpcAction = z.object({
  /** 条件：resume、fork、model 等；写数组时全部满足才发 */
  if: z.union([z.string(), z.array(z.string())]).optional(),
  method: z.string().optional(),
  params: z.record(z.string(), z.unknown()).optional(),
  /** 记录流直接写整条记录（例如 Pi 的 { "type": "prompt", "message": "{input}" }） */
  record: z.record(z.string(), z.unknown()).optional(),
  /** 只发不等回复（通知） */
  notify: z.boolean().default(false),
  /** 失败了也不影响这一轮（例如查统计、起会话名这种锦上添花的请求） */
  optional: z.boolean().default(false),
  /** 回复也交给输出映射（output.events），例如 Pi 的 get_session_stats 回复里有准确的上下文占用 */
  parse: z.boolean().default(false),
  /** 回复存进变量，后面的 id 路径和条件可以用 */
  save: z.string().optional(),
  timeoutMs: z.number().int().positive().optional(),
  /** 为什么发这个（给人看） */
  why: z.string().optional(),
})
export type RpcAction = z.infer<typeof RpcAction>

export const RpcDone = z.object({
  /** 收到这样的记录算这一轮结束（键可以是 method、type、message.role 这样的路径） */
  when: z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()])),
  /** 成功的条件；路径以 $. 开头是这条记录里的字段，否则是 remember 存下的记录 */
  ok: z.union([z.string(), z.array(z.string())]).optional(),
  error: z.union([z.string(), z.array(z.string())]).optional(),
})
export type RpcDone = z.infer<typeof RpcDone>

export const RpcRemember = z.object({
  when: z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()])),
  as: z.string(),
})
export type RpcRemember = z.infer<typeof RpcRemember>

/**
 * CLI 发来的、要用户回答的请求（例如 Pi 扩展的确认框、选择框）：按 when 认出来，交给页面的提问卡片，
 * 用户的选择按 allow / deny 的模板回给 CLI。模板里 {id} 是请求的 id，{answer} 是用户选的或填的内容；
 * title、detail、options 写「$.路径」取请求里的字段
 */
export const RpcAsk = z.object({
  when: z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()])),
  kind: z.enum(['command', 'file', 'tool', 'question']).default('question'),
  title: z.string().default(''),
  detail: z.string().default(''),
  options: z.string().optional(),
  allow: z.record(z.string(), z.unknown()),
  deny: z.record(z.string(), z.unknown()),
})
export type RpcAsk = z.infer<typeof RpcAsk>

/**
 * 常驻 RPC 的配置。kind 为 spec 时完全按这里的声明执行；codex / claude
 * 用各自适配器处理协议里特殊的地方（审批请求、控制消息），但同样走统一的会话引擎。
 */
export const RpcSpec = z.object({
  kind: z.enum(['spec', 'codex', 'claude']).default('spec'),
  /** 发出去的请求带 jsonrpc: "2.0"（标准 JSON-RPC） */
  jsonrpc: z.boolean().default(false),
  /** 进程起来后的握手，按顺序发 */
  handshake: z.array(RpcAction).default([]),
  /** 开始一轮；续接、分叉时可以用 resume / fork 换一套 */
  start: z.array(RpcAction).default([]),
  resume: z.array(RpcAction).optional(),
  fork: z.array(RpcAction).optional(),
  steer: RpcAction.optional(),
  interrupt: RpcAction.optional(),
  /** 压缩上下文（features.compact 为 native 时）：续接会话后按顺序发，最后一个回复成功就算压缩完了 */
  compact: z.array(RpcAction).optional(),
  /** 这一轮结束、交结果之前再发的请求（例如查一次准确的用量），一般配 optional 和 parse */
  after: z.array(RpcAction).default([]),
  /** CLI 发来的要用户回答的请求；没对上的请求当普通记录交给输出映射 */
  asks: z.array(RpcAsk).default([]),
  /** 这一轮结束后、关 stdin 前发的消息（例如 Command Code 的 session/exit） */
  exit: RpcAction.optional(),
  /** 会话 id、轮次 id 从哪个回复的哪个字段取（路径相对 save 的变量） */
  sessionId: z.string().default(''),
  turnId: z.string().default(''),
  /** 事件包了一层时解开的路径，例如 Command Code 的 $.event */
  unwrap: z.string().default(''),
  /** 记住某类记录，供 done 里的成功条件使用（例如 Pi 最后的 assistant 消息） */
  remember: z.array(RpcRemember).default([]),
  /** 这一轮怎么算结束 */
  done: z.array(RpcDone).default([]),
  /** 结束后等多久再关 stdin；期间有新输出会取消 */
  closeDelayMs: z.number().int().nonnegative().default(0),
  /** 没设置回合上限时的默认值（0 表示不传） */
  defaultMaxTurns: z.number().int().nonnegative().default(0),
  /**
   * CLI 自己没有回合上限参数时，面板数这类记录（一次模型请求一条，例如 Pi 的 turn_start），
   * 超过设置里的回合上限就按 interrupt 停下，这一轮算失败
   */
  turnLimit: z.object({ when: z.record(z.string(), z.unknown()) }).optional(),
  /** 插话要等 CLI 的下一个模型请求才取走，页面上先显示成「待取走」 */
  deferSteer: z.boolean().default(false),
  /** 从 CLI 问出「/」命令（插件的命令、插件包里的模板和 Skill，见 shared/cli/commands-query.ts） */
  commandsQuery: CommandsQuery.optional(),
  /** 发出去的那句被当命令自己处理、可能不开新一轮时怎么认出来（见 shared/cli/commands-query.ts） */
  handled: HandledReply.optional(),
  /**
   * 插话要等正在执行的命令跑完才会被取走（Pi 的 steer）：命令跑太久时面板用这一套让它马上处理。
   * 先按 take 收回还排着的插话（texts 是回复里插话原文列表的路径），收回的是空的说明已经被取走了，什么都不做；
   * 否则按 stop 停下这一轮（会中断正在执行的命令），停下时的结束记录不算这一轮结束，
   * 再按 then 把收回的插话作为新的一句交给它（{text}）
   */
  redirect: z
    .object({
      take: RpcAction,
      texts: z.string(),
      stop: RpcAction,
      then: z.array(RpcAction).default([]),
    })
    .optional(),
  /** 协议自己处理提问和审批，不用面板的 MCP 工具 */
  nativeAsk: z.boolean().default(false),
  /** 能主动查账号额度、列 Skill */
  limitsQuery: z.boolean().default(false),
  skillsQuery: z.boolean().default(false),
  /** Skill 列表里包含已安装插件的 */
  pluginSkills: z.boolean().default(false),
  /** 内置 Skill 装到哪个目录（列表走协议、不从目录读时用） */
  skillsDir: z.string().default(''),
  /** 只查询、不跑任务时的启动参数（例如 Codex 的 ["app-server"]） */
  queryArgs: z.array(z.string()).default([]),
})
export type RpcSpec = z.infer<typeof RpcSpec>
export type RpcSpecInput = z.input<typeof RpcSpec>

/**
 * 占位符填充：{name} / {url} / {dir} 是每次调用都不同的地址，先换掉，不让 vars 覆盖。
 * 所有占位符（包括内建三个）都跳过 `${...}` 这类 TS 插值：模板里有 `${what}等了…`、
 * `${name}` 这类写法，不能被当成占位符改掉。vars 只认自己有的键（不用 in，免得命中原型链上的 constructor / toString）
 */
function fillers(spec: McpSpec, name: string, url: string, dir: string, override: Record<string, string | number>) {
  const vars = { ...spec.vars, ...override }
  const fillStr = (s: string) =>
    s
      .replace(/(?<!\$)\{name\}/g, () => name)
      .replace(/(?<!\$)\{url\}/g, () => url)
      .replace(/(?<!\$)\{dir\}/g, () => dir)
      .replace(/(?<!\$)\{([A-Za-z][A-Za-z0-9]*)\}/g, (whole, key: string) =>
        Object.hasOwn(vars, key) ? String(vars[key]) : whole,
      )
  const fillAny = (v: unknown): unknown =>
    typeof v === 'string'
      ? fillStr(v)
      : Array.isArray(v)
        ? v.map(fillAny)
        : v && typeof v === 'object'
          ? Object.fromEntries(Object.entries(v).map(([k, x]) => [fillStr(k), fillAny(x)]))
          : v
  return { fillStr, fillAny }
}

/**
 * 把工具的名字和地址填进 CLI 定义里的 MCP 配置，得到参数和要写的文件。
 * dir 是面板这一轮自己的临时目录（绝对路径），配置里写 {dir} 的文件放这里，不进用户的项目
 */
export function mcpConfig(
  spec: McpSpec,
  name: string,
  url: string,
  dir = '',
  override: Record<string, string | number> = {},
) {
  const { fillStr, fillAny } = fillers(spec, name, url, dir, override)
  return {
    args: spec.args.map(fillStr),
    files: Object.entries(spec.files).map(([p, content]) => ({ path: fillStr(p), content: fillAny(content) })),
  }
}

/**
 * 只在设置开关打开时才注入的扩展（McpSpec.extras）：开关关着时文件不写、参数不加，
 * CLI 里根本不会注册这些工具。
 * options 是 build options（含默认值），按「opt.<id>」判断；不传时一个都不注入
 */
export function mcpExtras(
  spec: McpSpec,
  name: string,
  url: string,
  dir = '',
  options: Record<string, boolean | string> = {},
  override: Record<string, string | number> = {},
) {
  const on = spec.extras.filter((e) => options[e.option])
  if (!on.length) return { args: [] as string[], files: [] as { path: string; content: unknown }[] }
  const { fillStr, fillAny } = fillers(spec, name, url, dir, override)
  return {
    args: on.flatMap((e) => e.args).map(fillStr),
    files: on.flatMap((e) =>
      Object.entries(e.files).map(([p, content]) => ({ path: fillStr(p), content: fillAny(content) })),
    ),
  }
}

const Dirs = z.object({ user: z.array(z.string()).default([]), repo: z.array(z.string()).default([]) })

export const CliSpec = z.object({
  id: z
    .string()
    .regex(/^[a-z][a-z0-9-]{1,30}$/, 'id 只能是小写字母、数字和 -')
    .describe('唯一标识，写进设置和 Agent 配置里'),
  name: z.string().min(1),
  command: z.string().min(1),
  versionArgs: z.array(z.string()).default(['--version']),
  npmPackage: z.string().default(''),
  /** 改了包名之后，以前用过的包名：安装新包前先卸掉旧的，否则两个包都提供同一个命令，npm 会报 EEXIST */
  npmRenameFrom: z.array(z.string()).default([]),
  brew: z.array(z.string()).default([]),
  /**
   * 官方原生安装（不经 npm 的独立可执行文件，例如 Claude Code 的 install.sh / install.ps1）：
   * 本机还没装时「安装」按钮用它；装好的原生版优先于 PATH 里的同名命令（设置里没填可执行文件时）
   */
  native: z
    .object({
      /** 原生版的命令位置（~ 开头；Windows 上按 PATHEXT 补 .exe） */
      bin: z.string().min(1),
      /** 原生版的版本文件目录：识别安装来源、卸载时一起删（登录信息和配置不在这里） */
      data: z.string().default(''),
      /** 安装命令：第一个是程序，后面是参数 */
      install: z.object({ unix: z.array(z.string()).min(1), windows: z.array(z.string()).min(1) }),
      /** 已装原生版时的更新参数（交给原生命令本身） */
      update: z.array(z.string()).default(['update']),
      /**
       * 面板自己下载原生版（不跑 install 命令）：官方脚本下几百 MB 时一点输出都没有、连不上也不报错。
       * 有它时按 `{base}/latest` 取版本、`{base}/{版本}/manifest.json` 取各平台的文件名、大小和 SHA256，
       * 经面板的代理和断点续传下载 `{base}/{版本}/{平台}/{文件名}`，校验后用它运行 setup 参数完成安装；
       * 官方地址连不上时退回 npm 安装 npmPackage。没有它时照旧运行 install 命令
       */
      release: z
        .object({
          base: z.string().url(),
          /** 下载下来的可执行文件自己完成安装的参数（Claude Code 是 `install`） */
          setup: z.array(z.string()).default(['install']),
        })
        .optional(),
    })
    .optional(),
  installHint: z.string().default(''),
  docsUrl: z.string().default(''),
  /** 界面上的标识色 */
  color: z.string().default('#64748b'),
  /**
   * CLI 自带的待办 / 计划模型用得上、面板也解析得出（→ task.todos）。
   * Claude Code、Codex 都不写：Claude Code 2.1.268 起新模型没有 TodoWrite，Codex 默认不再给 update_plan
   * （2.1.357、0.179.0 实测，scripts/real-cli/facts.mjs 每天核对）；老版本发来的照样解析显示。
   * Chat 模式的提示词按它决定说不说「面板会显示你的待办」：没解析的 CLI（Pi 没有待办工具、Command Code 的不解析）不这么说
   */
  todos: z.boolean().default(false),
  /**
   * 模型列表是运行 CLI 读出来的（例如 Codex 的 app-server 列模型）：界面上这组叫「{cli} 读取」；
   * 否则是配置里写的或从安装包、配置文件里取的，叫「{cli} 内置」
   */
  modelsRead: z.boolean().default(false),
  models: z.array(z.object({ id: z.string(), label: z.string(), isDefault: z.boolean().optional() })).default([]),
  /**
   * off：这一档是「关掉思考」（Pi 的 off、Codex 的 none）。模型目录只记思考的各档，不记关；
   * 目录认识的模型只要能思考，就照样给这一档。CLI 没有能真正关掉思考的写法时不要列这一档。
   * env：选了这一档时加的环境变量（Claude Code 关思考没有命令行参数，靠环境变量）；值是 JSON 对象时和已有的同名变量合并
   */
  efforts: z
    .array(
      z.object({
        id: z.string(),
        label: z.string(),
        off: z.boolean().optional(),
        env: z.record(z.string(), z.string()).optional(),
      }),
    )
    .default([]),
  /** 思考强度跟着模型走，不用 efforts 的全局列表过滤 */
  effortsFromModel: z.boolean().default(false),
  /** 会话不支持中途换思考强度：换了强度也开新会话 */
  effortBoundSession: z.boolean().default(false),
  tiers: z.object({ high: Tier, medium: Tier, low: Tier }).optional(),
  permissions: z
    .array(
      z.object({
        id: z.string(),
        label: z.string(),
        hint: z.string().default(''),
        /** 选了这一档时 CLI 仍然发来的确认请求由面板直接允许（见 PermissionOption.autoAllow） */
        autoAllow: z.boolean().optional(),
        /** 选了这一档时命令只有认得出是只读的才自动放行，别的照常弹卡（见 PermissionOption.askWrites） */
        askWrites: z.boolean().optional(),
        /** 这一档能执行命令、但没有确认环节（见 PermissionOption.noAsk） */
        noAsk: z.boolean().optional(),
      }),
    )
    .min(1),
  defaultPermission: z.string().optional(),
  /** 从哪里读可用模型：内置读取方式的名字（commandcode、pi）；不写时只用 models 里列的 */
  modelsFrom: z.string().default(''),
  /** 只读的权限（只分析不改文件时用，例如优化项目说明）；非交互时会拦下改动的权限也算 */
  readOnlyPermission: z.string().default(''),
  args: z.array(ArgRule),
  /**
   * 设置里的「额外参数」只保留这些参数（每个都带一个值，长参数也认 --x=值 的写法），其余丢掉。
   * 例如 Codex 的 app-server 只认配置类参数（-c、--enable、--disable），设置里按 codex exec 写的其他参数会让它启动失败。
   * 不写表示全部保留
   */
  extraArgsKeep: z.array(z.string()).default([]),
  /**
   * 怎么调用：默认 stdin（任务描述从 stdin 传入、进程一轮后退出）；
   * rpc 是常驻的双向协议（stdin/stdout 一行一条 JSON），可以执行中插话、中断，具体写法见 rpc
   */
  protocol: z.enum(['stdin', 'rpc']).default('stdin'),
  /** 常驻协议怎么握手、开始一轮、插话、判断结束，见 RpcSpec */
  rpc: RpcSpec.optional(),
  /** protocol 为 rpc 时用这套参数（不带 -p / --output-format） */
  rpcArgs: z.array(ArgRule).optional(),
  /** stdout 怎么解析：内置解析器的名字（claude、commandcode），或者事件映射 */
  output: z.union([z.string(), OutputSpec]),
  /**
   * 角色说明怎么给：追加系统提示词的参数（如 --append-system-prompt），不给时拼进任务描述。
   * 写 true 表示 CLI 自己的协议里就能传（例如 Codex 的 developerInstructions），不加参数
   */
  systemPromptFlag: z.union([z.string(), z.literal(true)]).default(''),
  /**
   * 这个 CLI 能把系统提示词从文件读时用的参数（值写成文件路径）：例如 Pi 的 --append-system-prompt 会读文件内容。
   * 填了就总是传文件路径（invoke 把角色说明写进这一轮的临时目录），参数里不再带多行文本：
   * Windows 上参数里的换行会让 cmd.exe 截断命令行，后面的参数（例如 Pi 的 -e 桥接扩展）会全部丢失
   */
  systemPromptFileFlag: z.string().default(''),
  /**
   * 系统提示词只能靠 mod / 插件追加（Command Code 的 `--mod`）：面板写一个只追加「回复语言」规则的 mod，
   * 参数里传路径（`systemPromptModPath`）。这类 CLI 没有 --append-system-prompt，角色说明只能进任务描述，
   * 而模型的原生思考主要跟系统提示词走，语言规则放在那里才稳
   */
  systemPromptMod: z.boolean().default(false),
  /**
   * 会话的系统提示词定死在第一轮：续接时传新的也不生效，要到压缩后才换（Codex 的 developerInstructions，0.179.0 实测）。
   * true 时面板按段记指纹，续接时把变了的那几段补进这一轮的消息（shared/prompt/system-sections.ts）。
   * 不写表示每次启动都按新传的来（Claude Code 靠 --system-prompt-snapshot off，Pi 1.11.0 实测本来就是）
   */
  systemPromptPinned: z.boolean().default(false),
  features: z
    .object({
      /** 执行中能插话 */
      steer: z.boolean().default(false),
      /** 没有插话协议，但能用面板的 MCP 工具（read_user_notes）取执行中的补充 */
      notes: z.boolean().default(false),
      /**
       * 回复完不关进程，把下一条消息交回同一个进程开下一轮（面板保活）。
       * 与 notes 无关：notes 管「怎么取补充」，这里管「进程能不能留着等下一句」。
       * 常驻协议（rpc.next）的 CLI 都该开，否则每轮都要重启 + 恢复会话，首字延迟明显
       */
      keepAlive: z.boolean().default(false),
      /** 压缩上下文：native 走协议（rpc.compact），slash 是发「/compact」，summary 是让它写摘要、下一轮开新会话 */
      compact: z.enum(['native', 'slash', 'summary']).default('summary'),
      /** 会话中途能不能换模型（换了模型续接同一个会话，不用开新会话带上对话记录），见 ModelSwitch */
      modelSwitch: ModelSwitch.default(false),
      /**
       * 会话能在别的目录里续接：中途开了独立分支、换了工作目录也照样续接原来的会话，不用丢掉重开再带对话记录。
       * Claude Code 按会话 id 全局找（2.1.316 实测，续接后工作目录是这次启动的目录）；Pi 会停下来问要不要分叉，不能开
       */
      resumeAnyDir: z.boolean().default(false),
      /**
       * 会话能分叉到哪：before 能分叉到任意一轮之前（rpc.turnId 记下每轮的位置，分叉时 {forkBefore} 是要丢掉的第一轮），
       * turn 能截到某一轮（Codex，内置适配器用轮次 id），end 能截到某条回复（Claude Code，参数里用 {forkEnd}），
       * latest 只能从最后分叉（要有分叉参数，见 args 里的 fork 条件），none 不能分叉（带上对话记录开新会话）
       */
      fork: z.enum(['before', 'turn', 'end', 'latest', 'none']).default('none'),
      /**
       * 自动压缩：config 是把 token 数写进参数（参数规则里用 {autoCompactTokens}，例如 Codex），
       * env 是用环境变量告诉 CLI 百分比（autoCompactEnv），panel 是面板在一轮结束后压缩
       */
      autoCompact: z.enum(['config', 'env', 'panel']).default('panel'),
      /** 审查改动：native 走 CLI 自己的审查模式（内置适配器），prompt 按审查要求跑一轮 */
      review: z.enum(['native', 'prompt']).default('prompt'),
      /**
       * 账号额度：query 能经 RPC 主动查（rpc.limitsQuery），control 能经 stream-json 控制协议的 get_usage 主动查
       * （Claude Code，执行中也推送），push 执行时才报告，none 没有
       */
      limits: z.enum(['query', 'control', 'push', 'none']).default('none'),
      /**
       * CLI 自己报这一轮花了多少钱（Claude Code 的 total_cost_usd、Pi 的 usage.cost）。不报的按模型目录里填的单价折算，
       * 没填单价就算不了费用：新建对话设费用上限时界面据此写明「只有 token 上限生效」（分析稿 A6）
       */
      cost: z.boolean().default(false),
      /**
       * 模型在一条回复里发好几个工具调用时 CLI 能不能照收（并行工具调用）：yes 能、no 不能、unknown 没实测过。
       * 不是 no 的，面板在编排说明里加一句「互不依赖的调用放在同一条回复里一起发」（server/orch-hint.ts，设计稿 15.3 方案 A）
       */
      parallelTools: z.enum(['yes', 'no', 'unknown']).default('unknown'),
      /**
       * 模型把给用户的最终答复放在这一轮所有工具调用之后单独发（Codex 的 GPT 模型：过程中的话是 commentary，
       * 最终答复在最后，连 end_turn 也在它前面）。开了的话 end_turn 之后的那段文字照常显示，不当「收尾那句」藏起来，
       * 否则整段答复都看不到、对话像是说到一半就停了（2026-12-11 Codex 实跑导出）
       */
      finalAfterTools: z.boolean().default(false),
      /**
       * 模型已经在输出又停住多少秒算「输出到一半停了」（server/exec/stall-watch.ts）。不写按 45 秒；
       * 高强度推理常常大半分钟一个字都不流的（Codex 的 GPT 模型）写长一些，免得一直误报没有响应（用户 2026-12-19）
       */
      stallSec: z.number().int().min(10).max(600).optional(),
      /** 参数规则里会写成参数的手动上限（{contextWindow}、{maxOutput}），面板据此知道这两项能交给 CLI */
      limitArgs: z.array(z.enum(['context', 'maxOutput'])).default([]),
      autoCompactEnv: z.string().default(''),
      /**
       * 自家模型的名字（正则，按映射后的真实模型名匹配）：设置里没亲手选过百分比时，这些模型什么时候压缩交给 CLI 自己决定，
       * 其余模型照面板的默认百分比。CLI 对自家模型有专门的阈值（Claude Code 2.1.334 起 1M 模型约 40 万就压），传了百分比反而推迟
       */
      autoCompactOwn: z.string().default(''),
      /** 会话里认识「/命令」和「/Skill」，原样发过去；否则面板展开 */
      slash: z.boolean().default(false),
      /** 会话里自己就有的内置命令（例如 init）：面板的同名内置命令原样发过去，不再展开 */
      nativeCommands: z.array(z.string()).default([]),
      /** 设置里手动改的上下文窗口、最大输出用哪个环境变量传给 CLI；不写表示 CLI 不接受 */
      limitEnv: z.object({ context: z.string().optional(), maxOutput: z.string().optional() }).default({}),
      /**
       * 长上下文要靠模型名后缀开（Claude Code 的 [1m]）：这一轮用的上下文窗口（手动设的，或按映射 / 模型目录自动算的）
       * 不小于 min 时，交给 CLI 的模型名后面加上 suffix。Claude Code 认得出是自家模型时不看 limitEnv 的窗口，
       * 只按模型名决定窗口，不加后缀就一直按 200K 算、提前压缩。CLI 报回来的模型名会去掉后缀再用。
       * models 是 CLI 认得出的自家模型名（正则，不分大小写）：只给它们加后缀。别家的模型（网关里的 deepseek 这类）
       * 按 limitEnv 的窗口走，加了后缀 CLI 反而每次报 unrecognized_model（2026-11-05 实测）；不写表示都加
       */
      longContext: z
        .object({ suffix: z.string().min(1), min: z.number().int().positive(), models: z.string().optional() })
        .optional(),
      /**
       * 或者写进 CLI 的配置文件（账号方式下用，API 方式由 auth.api.modelLimits 写）：只在这一轮里加上，结束后还原。
       * at 是模型条目的位置，{provider}、{model} 是模型 ID「provider/model」的两段，例如 Pi 的
       * providers.{provider}.modelOverrides.{model}；context / maxOutput 是写进条目的键名
       */
      limitFile: z
        .object({
          file: z.string(),
          at: z.string(),
          context: z.string().optional(),
          maxOutput: z.string().optional(),
        })
        .optional(),
    })
    .default({
      steer: false,
      notes: false,
      keepAlive: false,
      compact: 'summary',
      fork: 'none',
      autoCompact: 'panel',
      autoCompactEnv: '',
      autoCompactOwn: '',
      slash: false,
      nativeCommands: [],
      limitEnv: {},
      modelSwitch: false,
      resumeAnyDir: false,
      review: 'prompt',
      cost: false,
      parallelTools: 'unknown',
      finalAfterTools: false,
      limits: 'none',
      limitArgs: [],
    }),
  /** 项目里每次启动会读的说明文件；第一个是还没有文件时新建的那个 */
  docs: z.array(z.string().regex(/^(?!\/)(?!.*\.\.)[\w.\-/]+$/, '只能是项目目录里的相对路径')).default(['AGENTS.md']),
  /** 项目设置里说明文件那一页的说明 */
  docsNote: z.string().default(''),
  /** 用户目录里的全局说明文件（~ 开头，可以用 ${ENV:-默认值}），「挂载到 Agent」往这里写一个标记块（ADR 0108） */
  globalDoc: z.string().default(''),
  /** 全局说明里把另一个文件并进来的写法，{path} 换成路径；有它「挂载到 Agent」用导入，没有用文字指路 */
  globalDocImport: z.string().default(''),
  /**
   * 同目录下这个文件有内容时，CLI 只读它、不读 globalDoc（Codex 的 AGENTS.override.md）：
   * 「挂载到 Agent」写的那一段这时不生效，页面上要说出来。不写表示没有这种文件
   */
  globalDocOverride: z.string().default(''),
  /** 「挂载到 Agent」把技能和工具指过来的写法（ADR 0113）；不写就只能在全局说明里写一段文字指路 */
  mount: CliMount.optional(),
  /** 这个 CLI 自带的能力，例如 image（自己会出图）：面板有同类能力时默认不勾，免得两套 */
  builtinCaps: z.array(z.string()).default([]),
  /** 会话栏「上下文」细分里 CLI 自己那部分的估计值（见 shared/context-breakdown.ts） */
  context: CliContextBase.optional(),
  /** Skill 目录（每个子目录一个 SKILL.md）：user 是相对用户目录（~ 开头），repo 是相对项目目录 */
  // install：「安装到 Agent」装到哪（shared/skills/agent-dirs.ts），不写用 user[0]
  skills: Dirs.extend({ install: z.string().optional() }).default({ user: [], repo: [] }),
  /** 自定义命令：目录下每个文件一个命令；md 是 Markdown（$ARGUMENTS 换成参数），toml 是 prompt 字段（{{args}} 换成参数） */
  commands: Dirs.extend({ format: z.enum(['md', 'toml']).default('md'), prefix: z.string().default('') }).default({
    user: [],
    repo: [],
    format: 'md',
    prefix: '',
  }),
  /** 设置里环境变量的示例 */
  envExample: z.string().default(''),
  /**
   * 设置里给用户的开关：打开时加上 env，参数规则里用条件「opt.<id>」判断（例如 Pi 的离线运行、codemode）。
   * default 是没改过时的状态。写了 choices 的是下拉选项（例如 Codex 的思考摘要）：值是选中的 id，
   * 参数里用「{opt.<id>}」填进去，default 写其中一个 id；下拉选项不加 env
   */
  options: z
    .array(
      z
        .object({
          id: z.string().regex(/^[a-z][a-zA-Z0-9]*$/),
          label: z.string(),
          /** 标题下一行的短说明（20 字左右）；写了它，hint 只放问号里（变量名、参数名写在 hint 里，不直接露出来） */
          desc: z.string().default(''),
          hint: z.string().default(''),
          default: z.union([z.boolean(), z.string()]).default(false),
          env: z.record(z.string(), z.string()).default({}),
          choices: z.array(z.object({ id: z.string().min(1), label: z.string() })).default([]),
        })
        .refine(
          (o) => (o.choices.length ? o.choices.some((c) => c.id === o.default) : typeof o.default === 'boolean'),
          {
            message: '下拉选项的 default 要是 choices 里的一个 id，开关的 default 要是 true / false',
          },
        ),
    )
    .default([]),
  /** 每次运行都加的环境变量（用户在设置里写的同名变量优先）：例如让无界面运行信任工作目录 */
  env: z.record(z.string(), z.string()).default({}),
  /**
   * env 里每个变量在设置页「默认环境变量」显示的中文名和说明：标题只放中文名，变量名和说明放问号里，
   * 用户看不懂一串大写的变量名（用户 2026-11-06 定）。env 里的键都要有一条（cli-spec.test.ts 核对）
   */
  envNotes: z.record(z.string(), z.object({ label: z.string(), hint: z.string().default('') })).default({}),
  /**
   * CLI 每次（或经常）往 stderr 打、和失败无关的提示行：pattern 是按行匹配的正则，why 写它是什么。
   * 进程中途退出时，失败原因里的「stderr 最后几行」去掉这些行，免得把常驻提示当成原因
   */
  stderrNoise: z
    .array(
      z.object({
        pattern: z.string().refine((p) => {
          try {
            new RegExp(p)
            return true
          } catch {
            return false
          }
        }, '不是有效的正则表达式'),
        why: z.string().default(''),
      }),
    )
    .default([]),
  /**
   * CLI 自动压缩「抖动」时的报错（压缩完马上又被一次工具输出填满，CLI 放弃这一轮）：pattern 是正则，why 写它是什么。
   * 认出来时面板不直接判失败，先在原会话里续一轮、让模型分段读取；不写表示这个 CLI 没有这种报错
   */
  compactThrash: z
    .object({
      pattern: z.string().refine((p) => {
        try {
          new RegExp(p)
          return true
        } catch {
          return false
        }
      }, '不是有效的正则表达式'),
      why: z.string().default(''),
    })
    .optional(),
  /**
   * 怎么把面板提供的工具（MCP，例如 UI 设计的设计工具）交给 CLI：args 是加的参数，files 是写进工作目录的配置文件
   * （路径 → JSON 内容；内容是字符串时原样写成文本文件，例如 Pi 的扩展脚本）。里面的 {url} 换成工具地址，{name} 换成工具名。
   * 不写表示这个 CLI 用不了面板的工具
   */
  mcp: McpSpec.optional(),
  /** CLI 自己配置文件里的设置项（ADR 0050，见 shared/cli/config-settings.ts）：设置页直接读写，只写改过的键 */
  configSettings: z.array(ConfigSetting).default([]),
  /** 项目信任（ADR 0050）：只在信任后才读的项目文件；参数规则里用 trust=approve / trust=deny（见 shared/cli/trust.ts） */
  trust: CliTrust.optional(),
  /** 钩子（ADR 0049）：结束前怎么问面板（见 shared/hooks/index.ts）；不写表示这个 CLI 只用一轮结束后的提醒兜底 */
  hooks: HooksSpec.optional(),
  /** 能不能只挂面板的 MCP 服务（外部服务经面板代理时用，见 shared/tool-gateway/takeover-spec.ts）；没实测的按不能 */
  takeover: CliTakeover.default(DEFAULT_TAKEOVER),
  /** 用户自己装的 MCP 工具存在哪个配置文件里；不写时面板不管这个 CLI 的 MCP 工具 */
  mcpStore: McpStore.optional(),
  /** 启动新会话前探测项目里的远程 MCP，卡住时在对话里提示；不写表示不探测 */
  mcpProbe: McpProbe.optional(),
  packages: CliPackages.optional(),
  runSkills: RunSkills.optional(),
  /** 账号和 API：怎么登录、凭据存在哪、怎么改用 API；不写时设置里没有账号和 API 的选项 */
  auth: CliAuth.optional(),
  /** 界面文案的翻译：{ "en": { "中文": "English" } } */
  i18n: z.record(z.string(), z.record(z.string(), z.string())).default({}),
})
export type CliSpec = z.infer<typeof CliSpec>
export type CliSpecInput = z.input<typeof CliSpec>

/** BuildOptions 里规则能用的字段 */
function value(o: BuildOptions, key: string): unknown {
  switch (key) {
    case 'model':
      return o.model
    case 'effort':
      return o.effort
    case 'permission':
      return o.permission
    case 'resume':
      return o.resume
    case 'systemPrompt':
      return o.systemPrompt
    case 'systemPromptModPath':
      return o.systemPromptModPath
    case 'maxTurns':
      return o.maxTurns
    case 'addDirs':
      return o.addDirs?.length ? o.addDirs : undefined
    case 'fork':
      return o.fork
    case 'forkBefore':
      return o.fork?.before
    case 'forkEnd':
      return o.fork?.end
    case 'systemPromptFile':
      return o.systemPromptFile
    case 'autoCompactTokens':
      return o.autoCompactTokens
    case 'contextWindow':
      return o.contextWindow
    case 'maxOutput':
      return o.maxOutput
    case 'title':
      return o.title
    case 'noEdit':
      return o.noEdit
    case 'nativeAgents':
      return o.nativeAgents
    case 'textOnly':
      return o.textOnly
    case 'trust':
      return o.trust
    default:
      // opt.<id>：设置里这个开关开着，或下拉选项选中的值
      return key.startsWith('opt.') ? o.options?.[key.slice(4)] || undefined : undefined
  }
}

/** 规则的条件（一个或一组，全部满足）对这次启动成不成立；没写条件算成立 */
export function ruleHolds(o: BuildOptions, cond: string | string[] | undefined) {
  return cond === undefined ? true : (Array.isArray(cond) ? cond : [cond]).every((c) => holds(o, c))
}

function holds(o: BuildOptions, cond: string) {
  const m = /^(!?)([\w.]+)(?:(!?=)(.*))?$/.exec(cond.trim())
  if (!m) return false
  const [, not, key, op, want] = m
  const v = value(o, key)
  if (op === '=') return String(v ?? '') === want
  if (op === '!=') return String(v ?? '') !== want
  return not ? !v : !!v
}

function fill(s: string, o: BuildOptions, item?: string) {
  // 键里允许点号：{opt.<id>} 填下拉选项选中的值
  return s.replace(/\{([\w.]+)(?:\|([^}]*)|:([^}]*))?\}/g, (_, key: string, sep?: string, def?: string) => {
    if (key === 'item') return item ?? ''
    const v = value(o, key)
    if (Array.isArray(v)) return v.join(sep ?? ',')
    return v === undefined || v === null || v === '' ? (def ?? '') : String(v)
  })
}

/** 按规则拼参数；设置里的额外参数放在最后 */
export function buildFromRules(rules: ArgRule[], o: BuildOptions): string[] {
  const out: string[] = []
  for (const r of rules) {
    const conds = r.if === undefined ? [] : Array.isArray(r.if) ? r.if : [r.if]
    if (!conds.every((c) => holds(o, c))) continue
    if (r.minVersion && !versionAtLeast(o.cliVersion, r.minVersion)) continue
    if (r.each)
      for (const item of (value(o, r.each) as string[] | undefined) ?? [])
        out.push(...r.args.map((a) => fill(a, o, item)))
    else out.push(...r.args.map((a) => fill(a, o)))
  }
  return [...out, ...o.extraArgs]
}

/**
 * 设置里的额外参数只留 keep 里的参数（每个带一个值；长参数也认 --x=值），其余丢掉；keep 为空时全部保留
 */
export function keepExtraArgs(args: string[], keep: string[]): string[] {
  if (!keep.length) return args
  const out: string[] = []
  for (let i = 0; i < args.length; i++) {
    const a = args[i]
    if (keep.includes(a) && i + 1 < args.length) out.push(a, args[++i])
    else if (keep.some((k) => k.startsWith('--') && a.startsWith(`${k}=`))) out.push(a)
  }
  return out
}

/** 规则里自己写了 {systemPrompt} 时（例如按是否传文件选参数），不再自动在末尾补一条 */
const mentionsPrompt = (rules: ArgRule[]) => rules.some((r) => r.args.some((a) => a.includes('{systemPrompt}')))

/** 配置编译成面板用的 CLI 定义 */
export function specToDefinition(input: CliSpecInput): CliDefinition {
  const spec = CliSpec.parse(input)
  const dict = spec.i18n
  // 配置自己带的翻译优先，其次是面板的词典（内置 CLI 的文案大多已经在里面）
  const tr = (s: string) => (s ? (dict[getLang()]?.[s] ?? t(s)) : s)
  const first = spec.models.find((m) => m.isDefault) ?? spec.models[0]
  const tier = (k: ModelTier) => spec.tiers?.[k] ?? { model: first?.id ?? '', effort: '' }
  const f = spec.features
  return {
    id: spec.id,
    name: spec.name,
    command: spec.command,
    versionArgs: spec.versionArgs,
    models: spec.models.map((m) => ({ ...m, label: tr(m.label) })),
    efforts: spec.efforts.map((e) => ({
      id: e.id,
      label: tr(e.label),
      ...(e.off ? { off: true } : {}),
      ...(e.env ? { env: e.env } : {}),
    })),
    effortsFromModel: spec.effortsFromModel,
    effortBoundSession: spec.effortBoundSession,
    tiers: { high: tier('high'), medium: tier('medium'), low: tier('low') },
    permissions: spec.permissions.map((p) => ({
      id: p.id,
      label: tr(p.label),
      hint: tr(p.hint),
      ...(p.autoAllow ? { autoAllow: true } : {}),
      ...(p.askWrites ? { askWrites: true } : {}),
      ...(p.noAsk ? { noAsk: true } : {}),
    })),
    defaultPermission: spec.defaultPermission ?? spec.permissions[0].id,
    systemPromptFlag: !!spec.systemPromptFlag,
    systemPromptFileFlag: spec.systemPromptFileFlag,
    systemPromptMod: spec.systemPromptMod,
    systemPromptPinned: spec.systemPromptPinned || undefined,
    buildArgs: (o) => {
      // 常驻协议和一次性执行的参数不一样（不能再带 -p / --output-format）
      const rules = spec.protocol === 'rpc' ? (spec.rpcArgs ?? spec.args) : spec.args
      // 系统提示词能传文件时用文件参数（调用方已经把内容写成文件，见 invoke）；
      // systemPromptFlag 为 true 时由协议传，不加参数；规则里自己写了 {systemPrompt} 的按规则来
      const promptFlag =
        spec.systemPromptFileFlag || (typeof spec.systemPromptFlag === 'string' ? spec.systemPromptFlag : '')
      const all =
        promptFlag && !mentionsPrompt(rules)
          ? [...rules, { if: 'systemPrompt', args: [promptFlag, '{systemPrompt}'] }]
          : rules
      return buildFromRules(all, { ...o, extraArgs: keepExtraArgs(o.extraArgs, spec.extraArgsKeep) })
    },
    installHint: spec.installHint || (spec.npmPackage ? `npm install -g ${spec.npmPackage}` : ''),
    npmPackage: spec.npmPackage,
    npmRenameFrom: spec.npmRenameFrom,
    brew: spec.brew,
    native: spec.native,
    docsUrl: spec.docsUrl,
    protocol: spec.protocol,
    rpc: spec.rpc,
    parser: spec.output,
    steer: f.steer,
    notes: f.notes,
    keepAlive: f.keepAlive,
    compact: f.compact,
    review: f.review,
    fork: f.fork,
    autoCompact: f.autoCompact,
    autoCompactEnv: f.autoCompactEnv,
    autoCompactOwn: f.autoCompactOwn,
    slash: f.slash,
    nativeCommands: f.nativeCommands,
    limitEnv: f.limitEnv,
    longContext: f.longContext,
    limitFile: f.limitFile,
    limitArgs: f.limitArgs.length ? f.limitArgs : undefined,
    modelSwitch: f.modelSwitch,
    resumeAnyDir: f.resumeAnyDir,
    parallelTools: f.parallelTools,
    finalAfterTools: f.finalAfterTools || undefined,
    stallSec: f.stallSec,
    limits: f.limits,
    cost: f.cost,
    docs: spec.docs,
    docsNote: tr(spec.docsNote),
    globalDoc: spec.globalDoc || undefined,
    globalDocImport: spec.globalDocImport || undefined,
    globalDocOverride: spec.globalDocOverride || undefined,
    mount: spec.mount,
    builtinCaps: spec.builtinCaps,
    context: spec.context,
    skills: spec.skills,
    commands: spec.commands,
    modelsFrom: spec.modelsFrom,
    readOnly: spec.readOnlyPermission,
    color: spec.color,
    todos: spec.todos || undefined,
    modelsRead: spec.modelsRead || undefined,
    envExample: spec.envExample,
    env: spec.env,
    envNotes: Object.fromEntries(
      Object.entries(spec.envNotes).map(([k, v]) => [k, { label: tr(v.label), hint: tr(v.hint) }]),
    ),
    stderrNoise: spec.stderrNoise.map((x) => new RegExp(x.pattern)),
    compactThrash: spec.compactThrash && new RegExp(spec.compactThrash.pattern, 'i'),
    options: spec.options.map((x) => ({
      ...x,
      label: tr(x.label),
      desc: tr(x.desc),
      hint: tr(x.hint),
      choices: x.choices.map((c) => ({ ...c, label: tr(c.label) })),
    })),
    configSettings: spec.configSettings.map((x) => ({
      ...x,
      label: tr(x.label),
      hint: tr(x.hint),
      unit: tr(x.unit),
      choices: x.choices.map((c) => ({ ...c, label: tr(c.label) })),
    })),
    mcp: spec.mcp,
    hooks: spec.hooks,
    takeover: spec.takeover,
    trust: spec.trust,
    mcpStore: spec.mcpStore,
    mcpProbe: spec.mcpProbe,
    runSkills: spec.runSkills,
    packages: spec.packages && {
      ...spec.packages,
      placeholder: tr(spec.packages.placeholder),
      recommended: spec.packages.recommended.map((r) => ({
        ...r,
        name: tr(r.name),
        desc: tr(r.desc),
        note: tr(r.note),
      })),
      overlaps: spec.packages.overlaps.map((o) => ({ ...o, note: tr(o.note) })),
      resources: spec.packages.resources && {
        ...spec.packages.resources,
        types: Object.fromEntries(Object.entries(spec.packages.resources.types).map(([k, v]) => [k, tr(v)])),
      },
      builtins: spec.packages.builtins && {
        ...spec.packages.builtins,
        items: spec.packages.builtins.items.map((x) => ({ ...x, label: tr(x.label), hint: tr(x.hint) })),
      },
      gallery: spec.packages.gallery && {
        ...spec.packages.gallery,
        types: Object.fromEntries(Object.entries(spec.packages.gallery.types).map(([k, v]) => [k, tr(v)])),
      },
    },
    auth: spec.auth && { ...spec.auth, accountNote: tr(spec.auth.accountNote) },
    spec: true,
  }
}
