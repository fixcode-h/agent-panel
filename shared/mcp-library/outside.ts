/**
 * MCP 页「外面也用」的两个勾（ADR 0113）：勾的就是挂载页上「我的」里的那一条，写同一份勾选
 * （mountsContract.picks，set: { 'mcp:<名字>': true/false }），不另存一份。这里只把挂载页的整份状态换成一个服务要显示的几行
 */
import { myMcpItemId } from '../mounts/items.ts'
import type { AgentBlocked, MountsState } from '../mounts/schema.ts'

export interface McpOutsideRow {
  cli: string
  name: string
  /** 勾着没有：没挂载的 Agent 勾了也只是先记下，挂载以后才写 */
  on: boolean
  /** 挂载着（新挂法）：勾选马上生效；不是就提示先去挂载页 */
  mounted: boolean
  /** taken 它自己的配置里已经有同名的：外面本来就在用，不用再勾 */
  blocked?: AgentBlocked
}

/** 一个自己的 MCP 服务在各个能挂工具的 Agent 上的情况；不能给外面用的（按项目生效的、Agent 自己配置里的）返回空数组 */
export function mcpOutsideRows(state: MountsState, name: string): McpOutsideRow[] {
  const id = myMcpItemId(name)
  if (!state.items.some((it) => it.id === id)) return []
  return state.agents
    .filter((a) => a.native)
    .map((a) => ({
      cli: a.cli,
      name: a.name,
      on: a.checked.includes(id),
      mounted: a.status === 'mounted' || a.status === 'broken',
      ...(a.blocked[id] && { blocked: a.blocked[id] }),
    }))
}
