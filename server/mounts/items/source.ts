import type { McpServer } from '../../../shared/library.ts'
import type { MountItem } from '../../../shared/mounts/items.ts'

/**
 * 能挂出去的东西从哪来（接口 + 注册表，ADR 0113）：自带和插件的技能、插件的工具组、用户自己的技能和 MCP 各是一个来源，
 * 登记在 ./index.ts。挂载页、生成挂载目录、写指向都只认这里的条目，加一种能力只加一个来源
 */
export interface MountEntry {
  item: MountItem
  /** 技能：放进挂载目录 skills/<技能名>/ 的整棵树（已经去掉面板补充 panel.md、panel/） */
  files?: () => Promise<Map<string, Buffer>>
  /** 工具、MCP 服务写进配置的条目名：查同名、页面预览要先知道名字，那时还不能发凭据。不写时按条目 id 的最后一段 */
  serverName?: string
  /**
   * 工具、MCP 服务：写给这个 Agent 的条目，名字就是条目名。要凭据的（GPT 生图）第一次发一个并回 client，
   * 之后带着同一个 client 来取；现在给不了（插件没跑起来）返回 undefined，这一条就先不写
   */
  server?: (a: {
    cli: string
    cliName: string
    client?: string
    /** 只是给页面看写的是什么：不许发凭据，没有现成能用的就返回 undefined */
    peek?: boolean
  }) => Promise<{ server: McpServer; client?: string } | undefined>
  /**
   * 经面板的对外入口给出去的工具组（ADR 0114）：不各写一条，勾了任意一组就补一条 panel-tools，
   * 里面能列哪些由入口按勾选算
   */
  viaPanel?: true
  /** 自动保护：保护的 id，写进接入凭据，面板没开时钩子程序靠它知道勾了哪些 */
  guard?: string
  /** 取消勾选、卸下时把发过的凭据作废 */
  release?: (client: string) => Promise<void>
}

export interface MountSource {
  id: string
  entries: () => Promise<MountEntry[]>
  /** 条目已经不在了（插件关着），它发过的凭据要作废：是这个来源的就收下、返回 true，等能作废时补做 */
  releaseGone?: (itemId: string, client: string) => boolean
}
