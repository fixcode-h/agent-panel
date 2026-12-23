/**
 * 收起来的插件工具（工具上的 deferFor，shared/plugins/deferred-tools.ts）在面板服务 more_tools 里的那一半（ADR 0085）：
 * 列出、查用法、代调。真正执行走插件自己这一轮的会话（mcp.ts 的 openPluginMcp），守卫、确认卡、进度、结果截短都和直接调一样，
 * 这里只管认名字、写清楚下一步怎么调。
 */
import { briefOf } from '../../shared/mcp-catalog/describe.ts'
import { proxyName } from '../../shared/mcp-proxy/names.ts'
import { moreToolsArgs, type DeferredPluginTool } from '../../shared/plugins/deferred-tools.ts'
import { log } from '../log.ts'
import { mcpText, toolListEntry } from './mcp-endpoint/rpc.ts'
import type { McpResult, McpTool } from './sdk.ts'

/** 一个插件服务这一轮的会话交给面板服务的入口 */
export interface DeferredPluginServer {
  server: string
  /** 这个服务的全部工具，deferred 是收起来的（每次现取，和插件自己的清单同一份） */
  tools: () => Promise<{ tool: McpTool; deferred: boolean }[]>
  call: (name: string, args: Record<string, unknown>, callId: string) => Promise<McpResult>
  cancel: (callId: string, reason: string) => void
}

/** 经 more_tools 的调用号：插件会话里还有 CLI 直接调的 JSON-RPC id，加前缀免得两边撞上、取消错了 */
export const moreCallId = (rpcId: unknown) => `more:${String(rpcId)}`

/** 这一轮收起来的插件工具。插件取工具清单时出错不影响面板自己的工具：记日志、当它没有收起来的 */
export async function deferredPluginTools(
  servers: DeferredPluginServer[] | undefined,
): Promise<(DeferredPluginTool & { tool: McpTool })[]> {
  const lists = await Promise.all(
    (servers ?? []).map(async (s) => {
      try {
        return (await s.tools()).filter((x) => x.deferred).map(({ tool }) => ({ server: s.server, tool }))
      } catch (e) {
        log.warn('plugin', `取插件收起来的工具时出错：${s.server}`, { error: (e as Error).message })
        return []
      }
    }),
  )
  return lists.flat()
}

/** 收起来的一个工具的完整定义（查用法、会话栏的上下文细分用）：名字写「服务/工具」，说明和参数同直接列出时一样 */
export const deferredEntry = ({ server, tool }: { server: string; tool: McpTool }) => ({
  ...toolListEntry(tool),
  name: proxyName(server, tool.name),
})

/** more_tools 的 name 指的是哪个会话的哪个工具：「服务/工具」、mcp__服务__工具、裸名字都认；只写「服务/」时 tool 为空 */
async function find(servers: DeferredPluginServer[], name: string) {
  for (const s of servers) {
    const prefix = [`${s.server}/`, `mcp__${s.server}__`].find((p) => name.startsWith(p))
    if (!prefix) continue
    const tool = name.slice(prefix.length)
    return { s, name: tool, tool: (await s.tools()).find((x) => x.tool.name === tool)?.tool }
  }
  // 裸名字挨个服务找：哪个插件取清单出错就跳过它，不影响别的
  for (const s of servers) {
    const tool = (await s.tools().catch(() => [])).find((x) => x.tool.name === name)?.tool
    if (tool) return { s, name, tool }
  }
  return undefined
}

async function listOf(s: DeferredPluginServer): Promise<string> {
  const rows = (await s.tools())
    .filter((x) => x.deferred)
    .map(({ tool }) => `- ${proxyName(s.server, tool.name)}：${briefOf(tool, tool.guide)}`)
  return `${s.server} 收在 more_tools 里的工具（先只写 name 看参数）：\n${rows.join('\n')}`
}

/**
 * more_tools 这次调用是不是冲着插件工具来的：是就在这里回答，不是返回 undefined（交给外部代理或面板自己的 more_tools）。
 * 没收起来的工具经这里调也照样执行，不为了入口不对把 Agent 挡回去
 */
export async function servePluginTool(
  servers: DeferredPluginServer[] | undefined,
  a: { name?: unknown; arguments?: unknown },
  rpcId: unknown,
  signal?: AbortSignal,
): Promise<McpResult | undefined> {
  const name = typeof a?.name === 'string' ? a.name.trim() : ''
  if (!servers?.length || !name) return undefined
  const hit = await find(servers, name).catch((e: Error) => e)
  if (hit instanceof Error) return mcpText(`取 ${name} 的工具清单时插件出错：${hit.message}`, true)
  if (!hit) return undefined
  if (!hit.tool)
    return mcpText(`${hit.name ? `${hit.s.server} 没有这个工具：${hit.name}。` : ''}${await listOf(hit.s)}`, !!hit.name)
  const args = moreToolsArgs(a.arguments)
  const full = proxyName(hit.s.server, hit.tool.name)
  if (!args) {
    const x = deferredEntry({ server: hit.s.server, tool: hit.tool })
    return mcpText(
      `${full}：${x.description}\n参数（JSON Schema）：${JSON.stringify(x.inputSchema)}\n调用：more_tools，name 写 ${full}，arguments 按上面的参数写。`,
    )
  }
  const callId = moreCallId(rpcId)
  const stop = () => hit.s.cancel(callId, 'CLI 断开了这次调用')
  signal?.addEventListener('abort', stop, { once: true })
  try {
    return await hit.s.call(hit.tool.name, args, callId)
  } finally {
    signal?.removeEventListener('abort', stop)
  }
}
