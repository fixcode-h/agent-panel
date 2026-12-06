/** 设置 →「MCP」插件页「在面板外使用」一节的数据（server/mcp-library/external.ts） */
export interface ExternalMcpView {
  /** 写进 CLI 配置的条目名 */
  name: string
  clis: {
    id: string
    name: string
    file: string
    /** none 没装；ours 装的是 client 那个接入方的；other 有同名条目但不是现有接入方的（凭据撤销了或用户自己改过） */
    state: 'none' | 'ours' | 'other'
    client?: string
  }[]
  clients: {
    id: string
    name: string
    clis: string[]
    createdAt?: number
    lastUsedAt?: number
    online?: boolean
    running?: number
  }[]
}
