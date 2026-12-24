/**
 * 和插件一起用的独立工具（UEToVS、EmmyLua 这类自己带 MCP 服务的，插件接口 25）：插件说有哪些、装没装、各 Agent 接没接，
 * 面板负责在挂载页显示、替用户往 Agent 的配置里写。它们不是面板的东西，不进挂载账本，卸下挂载时不跟着删。
 * 插件 SDK（server/plugins/sdk.ts）原样转出这几个类型，挂载页的接口也用它
 */

/** 配置里的一条 MCP 服务里认得出是谁的那几项；环境变量、请求头里可能有密钥，不给插件 */
export interface CompanionServer {
  command?: string
  args?: string[]
  url?: string
}

export interface CompanionCtx {
  /**
   * 能接 MCP 服务的 Agent。projectFiles 是它自己还会读的项目配置（相对项目根，例如 .mcp.json），没有的为空：
   * 有些工具的安装器把条目写在那里、提交给全组用，那样的 Agent 就不用再往全局配置里写一份
   */
  clis: { id: string; name: string; projectFiles: string[] }[]
  /** 这个 CLI 全局配置里的 MCP 条目；读不通当没有 */
  entries: (cli: string) => Promise<Record<string, CompanionServer>>
  /** 在这个目录里开这个 CLI 时，项目配置（projectFiles，含上面几层目录里的）带来的 MCP 条目；没有的为空 */
  projectEntries: (cli: string, root: string) => Promise<Record<string, CompanionServer>>
  /** 打开了这个插件的项目 */
  projects: { id: string; name: string; root: string }[]
}

export interface Companion {
  /** 所有插件里唯一，例如 uetovs */
  id: string
  /** 名字和说明用插件自己的 t() 取好 */
  name: string
  desc: string
  installed: boolean
  /** 没装时怎么装、装了但有问题时怎么办 */
  note?: string
  /** 去哪装 */
  url?: string
  /**
   * 替用户写进 Agent 全局配置的条目，和它自己的安装器写的一字不差；没有就只能看。
   * fields 是额外的字段（Codex 的 env_vars）；clis 是能替哪几个 Agent 写（CLI id），不写是都行，别的只显示接没接上
   */
  entry?: CompanionServer & { name: string; fields?: Record<string, unknown>; clis?: string[] }
  /** CLI id → 接上没有（全局配置或哪个项目的配置里有） */
  on: Record<string, boolean>
  /** 接着时要提醒的话 */
  warn?: string
}

/**
 * Agent 的全局配置里 entry.name 那一条是什么：same 和 entry 一样，能直接取消；more 是它、但多了几项（用户给它的工具设过放行），
 * 取消前要问一句；other 同名、内容不是它，是用户自己配的，面板不动。没有这一条就不写
 */
export type CompanionMatch = 'same' | 'more' | 'other'

/** 挂载页上的一行：插件说的那几项，加上面板自己查的 */
export interface CompanionRow extends Companion {
  /** 哪个插件带来的（显示名） */
  from: string
  /** 显示在挂载页哪个分类的末尾（./categories.ts）；插件一个分类都没有的为空 */
  category: string
  match: Record<string, CompanionMatch>
  /** CLI id → 会写进哪个文件（/ 分隔） */
  files: Record<string, string>
}
