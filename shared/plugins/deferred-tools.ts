/**
 * 插件工具按父对话模式收起来（ADR 0085）：插件在工具上写 deferFor（例如 ['coordinate']），这几种模式的父对话里就不直接列出，
 * 收进面板的 more_tools，名字写「服务/工具」（ue/ue_set），要用时还能查用法、照常执行。
 * 协调器只统筹、很少自己动手，插件的工具说明却整份跟着每次请求走：装了 UE 插件的协调器光工具定义就多带一万多 token。
 * 全能对话、子对话、派出的子任务和工作流节点不收。
 *
 * 这里放前后端共用的几样：哪些收、more_tools 里怎么介绍、把经 more_tools 的调用认成插件工具本身
 * （对话里的工具行、钩子和工具网关都按插件工具处理，和直接调一样）。
 */
import { briefOf } from '../mcp-catalog/describe.ts'
import type { ToolGuide } from '../mcp-catalog/types.ts'
import { proxyName, splitProxyName } from '../mcp-proxy/names.ts'
import { MORE_TOOLS, panelToolName } from '../panel-tools.ts'
import { installedPlugins, mcpPlugin } from './index.ts'

/** 这个工具在这种模式的父对话里要不要收起来；没有模式（子对话、子任务、节点、Chat）一律不收 */
export const deferredIn = (tool: { deferFor?: readonly string[] }, mode: string | undefined) =>
  !!mode && !!tool.deferFor?.includes(mode)

/** 收起来的一个插件工具：服务名加工具自己的定义 */
export interface DeferredPluginTool {
  server: string
  tool: { name: string; description?: string; guide?: Pick<ToolGuide, 'title' | 'summary'> }
}

/** more_tools 说明里插件那一段：名字和一句话作用都留着，Agent 才知道有这些、什么时候来找 */
export function pluginToolsText(list: DeferredPluginTool[]): string {
  if (!list.length) return ''
  const row = (x: DeferredPluginTool) => `${proxyName(x.server, x.tool.name)}（${briefOf(x.tool, x.tool.guide)}）`
  return (
    `下面这些插件工具在这个对话里不直接列出，name 写「服务/工具」：${list.map(row).join('、')}。` +
    '说明、技能或之前的对话里叫你直接调它们的，也从这里调。'
  )
}

/** 接在插件服务自己的说明（MCP 的 instructions）后面的一句：它的清单里少了几个，去哪找 */
export const deferredServerNote = (server: string, n: number) =>
  `${server} 还有 ${n} 个工具没有直接列出，收在面板的 more_tools 里：name 写「${server}/工具名」，先不写 arguments 看参数。`

/**
 * 续接的会话里，收起工具的服务和上次说的不一样了（升级了插件、换了角色或设置）：这一轮补一句。
 * 会话里还留着以前的用法说明和直接调用的记录，清单却已经是新的，不说的话 Agent 会照旧名字去调、调不到
 */
export function deferredChangeNote(before: string[], now: string[]): string {
  const added = now.filter((x) => !before.includes(x))
  const gone = before.filter((x) => !now.includes(x))
  const out: string[] = []
  if (added.length)
    out.push(
      `插件服务 ${added.join('、')} 的一部分工具从现在起不直接列出，收进了 more_tools（有哪些、做什么看它的说明）。` +
        `之前的说明里、对话里直接调它们的地方，都改成调 more_tools：name 写「服务/工具」（${added[0]}/…），先不写 arguments 看参数；还直接列着的照旧直接调。`,
    )
  if (gone.length) out.push(`插件服务 ${gone.join('、')} 的工具现在又都直接列出了：直接按名字调，不用再经 more_tools。`)
  return out.length ? `【面板】${out.join('\n')}` : ''
}

/** 工具名是哪个插件服务的：只有一个服务的插件按清单的 toolNames 认，认不准（几个服务、没登记）返回空 */
function serverOf(tool: string): string {
  const own = installedPlugins().filter((p) => p.mcpServers.length === 1 && tool in p.toolNames)
  return own.length === 1 ? own[0]!.mcpServers[0]! : ''
}

/**
 * more_tools 的 name 指的是哪个插件工具：「ue/ue_set」，也认带前缀的全名（mcp__ue__ue_set）和裸名字（ue_set）——
 * 模型会照记住的旧写法来。「ue/」这种只写服务的 tool 为空；不是插件工具返回 undefined
 */
export function pluginToolRef(name: unknown): { server: string; tool: string } | undefined {
  const n = typeof name === 'string' ? name.trim() : ''
  const full = /^mcp__(.+?)__(.+)$/.exec(n)
  const ref = full ? { server: full[1]!, tool: full[2]! } : splitProxyName(n)
  if (ref) return mcpPlugin(ref.server) ? ref : undefined
  const server = n ? serverOf(n) : ''
  return server ? { server, tool: n } : undefined
}

/** arguments 正常是对象；有的模型写成 JSON 字符串，能解析就照用。没写（只查用法）返回 undefined */
export function moreToolsArgs(v: unknown): Record<string, unknown> | undefined {
  if (v === undefined || v === null) return undefined
  if (typeof v === 'string') {
    try {
      const o: unknown = JSON.parse(v)
      if (o && typeof o === 'object' && !Array.isArray(o)) return o as Record<string, unknown>
    } catch {
      // 不是 JSON：按没写参数内容处理，由工具自己报缺哪个参数
    }
    return {}
  }
  return typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {}
}

export interface PluginCall {
  server: string
  tool: string
  args: Record<string, unknown>
}

/** CLI 报上来的一次工具调用是不是经 more_tools 调了插件工具：是就拆出真正的服务、工具和参数；只查用法、不是插件的返回 undefined */
export function pluginCallIn(toolName: string, input: unknown): PluginCall | undefined {
  if (panelToolName(toolName) !== MORE_TOOLS || !input || typeof input !== 'object') return undefined
  const { name, arguments: raw } = input as { name?: unknown; arguments?: unknown }
  const args = moreToolsArgs(raw)
  const ref = args && pluginToolRef(name)
  return ref?.tool ? { ...ref, args: args! } : undefined
}

/** 插件工具在 CLI 那边的全名，和直接挂着时一样 */
export const pluginToolFullName = (x: { server: string; tool: string }) => `mcp__${x.server}__${x.tool}`
