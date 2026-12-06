import type { McpResult, McpTool } from '../sdk.ts'
import { describeTool } from '../../../shared/mcp-catalog/describe.ts'
import { withIntent } from '../../../shared/mcp-catalog/intent.ts'

/**
 * MCP 的 JSON-RPC 分发（和传输无关）：面板每轮给 CLI 的插件会话（../mcp.ts）和插件对面板外开放的入口（./http.ts）共用。
 * 以前协议只写在 mcp.ts 里、跟「这一轮」的会话绑死，插件要给面板外的 Agent 开服务就得自己再写一份 JSON-RPC（ADR 0098）。
 * 这里只认方法、拼回包；工具从哪来、调用前要过什么守卫、结果怎么截短都由调用方在 handlers 里决定。
 */

export interface RpcMessage {
  jsonrpc?: string
  id?: string | number | null
  method?: string
  params?: any
}

export interface RpcHandlers {
  serverInfo: { name: string; version: string }
  /** 握手时交给客户端的服务级说明（很多客户端放进系统提示词） */
  instructions?: string
  list: () => McpTool[] | Promise<McpTool[]>
  /** 调一个工具；callId 是这次请求的 JSON-RPC id（取消时用它找）。工具找不到时不会调到这里 */
  call: (tool: McpTool, args: Record<string, unknown>, callId: string, msg: RpcMessage) => Promise<McpResult>
  /** 客户端发 notifications/cancelled */
  cancel?: (requestId: string, reason: string) => void
}

export const mcpText = (text: string, isError = false): McpResult => ({
  content: [{ type: 'text', text }],
  ...(isError ? { isError } : {}),
})

/** tools/list 里的一项：声明了使用时机的补在说明后面（插件接口 8），执行代码类补 intent 参数，声明了作用的按 MCP 注解告诉客户端 */
export function toolListEntry({ name, description, inputSchema, effect, guide, intent }: McpTool) {
  return {
    name,
    description: describeTool(description, guide),
    inputSchema: withIntent(inputSchema, intent),
    ...(effect && { annotations: { readOnlyHint: effect !== 'edit' } }),
  }
}

/** 一条 JSON-RPC 请求 → 回包；通知（没有 id）返回 undefined */
export async function mcpDispatch(msg: RpcMessage, h: RpcHandlers): Promise<Record<string, unknown> | undefined> {
  const reply = (result: unknown) => ({ jsonrpc: '2.0', id: msg.id, result })
  if (msg?.method === 'notifications/cancelled') {
    h.cancel?.(String(msg.params?.requestId), String(msg.params?.reason ?? '调用被取消'))
    return undefined
  }
  if (msg?.id === undefined || msg?.id === null) return undefined
  switch (msg.method) {
    case 'initialize':
      return reply({
        protocolVersion: msg.params?.protocolVersion ?? '2025-03-26',
        capabilities: { tools: {} },
        serverInfo: h.serverInfo,
        ...(h.instructions && { instructions: h.instructions }),
      })
    case 'ping':
      return reply({})
    case 'tools/list':
      return reply({ tools: (await h.list()).map(toolListEntry) })
    case 'resources/list':
      return reply({ resources: [] })
    case 'prompts/list':
      return reply({ prompts: [] })
    case 'tools/call': {
      const name = String(msg.params?.name ?? '')
      const tool = (await h.list()).find((x) => x.name === name)
      if (!tool) return reply(mcpText(`没有这个工具：${name}`, true))
      const args = msg.params?.arguments && typeof msg.params.arguments === 'object' ? msg.params.arguments : {}
      return reply(await h.call(tool, args, String(msg.id), msg))
    }
    default:
      return { jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: `不支持 ${msg.method}` } }
  }
}
