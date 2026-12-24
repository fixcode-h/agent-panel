import { z } from 'zod'

const Fields = z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.array(z.string())])).default({})

/**
 * 自动保护（./guards.ts）的钩子：面板事件 → 这个 CLI 的原生事件，写不写 matcher。matcher 由 hooks.toolNames 的 edit、shell 拼出来；
 * also 是同一件事另外几个原生事件：Claude Code 工具后分成功（PostToolUse）和失败（PostToolUseFailure）两个，都要写
 */
export const GuardHooks = z.record(
  z.string(),
  z.object({ name: z.string(), also: z.array(z.string()).optional(), matcher: z.boolean() }),
)
export type GuardHooks = z.infer<typeof GuardHooks>

/**
 * CLI 定义的 mount 字段（ADR 0113）：面板的技能和工具怎么指到这个 Agent。
 * 一种写法一个 kind，实现是注册表（server/mounts/pointers/），代码不按 CLI 名字分支。
 * 没有这个字段、只有 globalDoc 的 CLI 照旧只写一段文字指路，技能写成约定里的一份目录。
 * 所有 ~ 和 ${变量:-默认} 的写法同 globalDoc
 */
export const MountPointer = z.discriminatedUnion('kind', [
  /**
   * 本地插件市场（Claude Code）：设置文件里登记一个目录市场和一个插件，技能、MCP、钩子都在插件里，
   * 以后改勾选不用再动这个文件
   */
  z.object({
    kind: z.literal('plugin-market'),
    /** 登记市场和插件的设置文件 */
    settings: z.string(),
    marketsKey: z.string(),
    pluginsKey: z.string(),
    /** 工具放行写在哪（键路径）和每个 MCP 服务一条的写法：{plugin} {server} */
    allowPath: z.array(z.string()).min(1),
    allowRule: z.string(),
    /**
     * 这个 CLI 第一次读到登记以后，自己记下市场、插件的 json 文件和键路径（{market}、{plugin} 是面板的市场名、插件名）：
     * 不是面板写的，但只因为面板的登记才有，卸下时一起清掉
     */
    known: z.array(z.object({ file: z.string(), path: z.array(z.string()).min(1) })).default([]),
    /** 自动保护写在插件自己的 hooks/hooks.json 里：不进设置文件，跟着插件一起开关 */
    hooks: GuardHooks.optional(),
  }),
  /** 技能目录里放一个链接，指到挂载目录的 skills；链接建不了时复制一份 */
  z.object({ kind: z.literal('skills-link'), dir: z.string() }),
  /**
   * 每个 MCP 服务往 mcpStore 的配置文件里写一条；fields 是额外写进条目的字段，
   * stdioFields 只写给本地进程的：Codex 的远程条目带着 env_vars 会报配置错、整个起不来（0.180 实测）
   */
  z.object({ kind: z.literal('mcp-entries'), fields: Fields, stdioFields: Fields }),
  /**
   * 自动保护的钩子写进 TOML 配置末尾，一个事件一段数组表（Codex 的 [[hooks.PreToolUse]]，ADR 0115）。
   * 前面插进别的钩子时序号会变，所以只往后加
   */
  z.object({
    kind: z.literal('hook-tables'),
    file: z.string(),
    /** 钩子在哪张表下面：hooks → [[hooks.<原生事件名>]] */
    table: z.string(),
    events: GuardHooks,
    /**
     * 钩子要用户信任了才跑的：信任以后 CLI 自己记在同一个文件的 [<table>."<key>"] 里，不是面板写的，卸下时按键一起删；
     * 没有这几条就是还没信任（schema.ts 的 untrusted）。
     * key 里 {file} 是配置文件的绝对路径，{event} 是蛇形的原生事件名（pre_tool_use），{group}、{hook} 是第几组、组里第几个，从 0 起
     */
    trust: z.object({ table: z.string(), key: z.string() }).optional(),
  }),
])
export type MountPointer = z.infer<typeof MountPointer>

export const CliMount = z.object({
  pointers: z.array(MountPointer).min(1),
  /** 技能清单里只给模型看名字：在写进全局说明的那一段里附「什么情况用哪个技能」的短索引 */
  skillIndex: z.boolean().default(false),
  /** 点名一个技能怎么打，{name} 是技能名（页面和短索引用） */
  skillCall: z.string().default('{name}'),
  /**
   * 面板启动它时关掉挂载进去的技能：args 里的 {items} 是每个技能按 item 拼好、逗号隔开的一串，{path} 是 SKILL.md 的路径。
   * 插件形式的用 offSettings 关，不用写这个
   */
  offSkills: z.object({ args: z.array(z.string()).min(1), item: z.string() }).optional(),
  /**
   * 面板启动它时用一份启动设置关掉挂载的那份（插件形式的技能和工具、并进全局说明的约定）：content 是设置内容，
   * args 里的 {file} 是设置文件的路径。这一轮已经用同一个参数传了钩子的设置文件（文件名是 with）时并进那一份：
   * 同一个参数给两遍只认后一个。没有这一项的 CLI，约定靠系统提示词里的一句「跳过那一段」（./block.ts 的 IN_PANEL_NOTE）
   */
  offSettings: z
    .object({ args: z.array(z.string()).min(1), with: z.string(), content: z.record(z.string(), z.unknown()) })
    .optional(),
  /**
   * 在面板外开的会话：会话号、项目目录从哪取（ADR 0114）。转接程序从凭据文件里读到这一份，
   * 没写的会话号自己生成一个，没写的目录用进程的当前目录
   */
  outside: z
    .object({
      /** 会话号在哪个环境变量里 */
      sessionEnv: z.string().optional(),
      /** 会话号在每次调用的 params._meta 的哪个键路径上：几个会话共用一个 MCP 进程的只能这么取（Codex 0.180 实测） */
      sessionMeta: z.array(z.string()).min(1).optional(),
      cwdEnv: z.string().optional(),
    })
    .default({}),
})
export type CliMount = z.infer<typeof CliMount>

export { MOUNT_NAME } from './name.ts'
