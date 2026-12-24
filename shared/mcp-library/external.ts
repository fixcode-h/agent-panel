/** 设置 →「MCP」插件页「在面板外使用」一节的数据（server/mcp-library/external.ts） */
export interface ExternalMcpView {
  /** 写进 CLI 配置的条目名 */
  name: string
  /**
   * 「挂载到 Agent」页上对应的条目 id（tool:<插件>.<组>，ADR 0113）：点「去挂载页」定位到它。
   * 插件清单没写 mount（旧版插件）时没有，这时挂载页上也没有这一项
   */
  item?: string
  clis: {
    id: string
    name: string
    file: string
    /** none 没装；ours 装的是 client 那个接入方的；other 有同名条目但不是现有接入方的（凭据撤销了或用户自己改过） */
    state: 'none' | 'ours' | 'other'
    client?: string
    /** 这个 CLI 走「挂载到 Agent」接（CLI 定义有 mount）：不再一键接入，页面上给一个跳到挂载页的按钮 */
    mountable?: boolean
    /** 挂载着，并且带着这一组工具 */
    mounted?: boolean
  }[]
  clients: {
    id: string
    name: string
    clis: string[]
    createdAt?: number
    lastUsedAt?: number
    online?: boolean
    running?: number
    /** 挂载到这个 CLI（id）时发的：在挂载页取消勾选或卸下才作废，这一页不给撤销 */
    mount?: string
  }[]
}
