/**
 * 能力表：每个能力登记一行——叫什么、哪些调用归它（claims）。工具网关（server/tool-gateway/）按这张表给每条调用记录标上能力，
 * 设置「调用记录」按它筛选；有几条路可选的（查找、校验）在设置「工具路由」里列出各条路现在能不能用。
 * 新能力只加一行，网关不按能力名写分支。
 *
 * claims 只看认出来的调用（shared/tool-gateway/classify.ts 的 ToolCall），不看回复文字。
 * 以前这张表还推算「打开改道后会改到哪」：改道默认只观察、从来没有真的用过，2026-12-23 用户定删掉（ADR 0084 文末）
 */
import { t } from '../i18n.ts'
import { sigMatches, type CustomToolSig } from '../custom-tools/match.ts'
import type { ToolCall } from '../tool-gateway/types.ts'
import type { CapabilityId } from './types.ts'

/** 认归属时用到的、调用以外的事实（由服务端按项目取好） */
export interface ClaimCtx {
  /** 这个项目能用的自建工具认得出的程序名 */
  customTools: CustomToolSig[]
}

export interface Capability {
  id: CapabilityId
  label: () => string
  /** 一句话说这个能力做什么：设置「工具路由」页只列有几条路可选的能力，没有的不写 */
  summary?: () => string
  /** 这次调用归不归它 */
  claims(call: ToolCall, ctx: ClaimCtx): boolean
}

/** 外部 MCP 服务上的查找工具（UEToVS、IDEA 的 lua_code、JetBrains 自带）：find 的路就是它们；经面板代理时按工具名收起来，改给 find（ADR 0085） */
export const EXTERNAL_FIND_TOOLS = [
  'lua_code',
  'search_symbols',
  // 下面三个 UEToVS 0.9 起停用、只会回一句「已移除」，0.13.3 才从它的工具列表里删掉；装着 0.13.3 之前版本的还会列出来，
  // 所以这里先留着不给 Agent。什么时候能删：用户几台电脑上的 UEToVS 都升到 0.13.3 以上（设置 → Agent 工具 →
  // 工具路由最下面「给 Agent 的工具」里看不到这三个名字）之后
  'search_lua',
  'search_lua_files',
  'get_lua_outline',
  'search_in_files_by_text',
  'search_in_files_by_regex',
  'find_files_by_name_keyword',
  'find_files_by_glob',
]

/** UE 的二进制资源 */
const ASSET = /\.(uasset|umap)$/i

/** UE 的编译程序：npm run build、cargo build 这类不算 */
const UE_BUILD = /^(?:build|unrealbuildtool|ubt|runuat|msbuild|devenv)$/

export const CAPABILITIES: Capability[] = [
  {
    id: 'find',
    label: () => t('查找'),
    summary: () => t('找文件、找符号、查引用。Agent 调面板的 find 时，按下面的顺序挑现在能用的路。'),
    claims: (c) =>
      (c.kind === 'panel' && c.panel === 'find') ||
      (c.kind === 'shell' && c.command?.category === 'search') ||
      (c.kind === 'read' && !!c.search) ||
      (c.kind === 'mcp' && EXTERNAL_FIND_TOOLS.includes(c.mcpTool ?? '')),
  },
  {
    id: 'verify',
    label: () => t('校验'),
    summary: () => t('改完对得上的文件后面板自己跑检查，只把报错推给 Agent。'),
    claims(c, ctx) {
      if (c.kind === 'panel') return c.panel === 'custom_tool'
      if (c.kind !== 'shell' || !c.command) return false
      const prog = c.command.program
      return (
        ctx.customTools.some((x) => x.role !== 'build' && sigMatches(x, prog)) ||
        (c.command.category === 'lint' && prog === 'luac')
      )
    },
  },
  {
    id: 'read-asset',
    label: () => t('读资源'),
    claims(c) {
      if (c.kind === 'mcp') return c.mcpTool === 'ue_asset'
      if (c.kind === 'read') return c.paths.some((p) => ASSET.test(p))
      if (c.kind !== 'shell' || c.command?.segments !== 1 || c.command.category !== 'read') return false
      return String(c.input.command ?? '')
        .split(/\s+/)
        .some((w) => ASSET.test(w.replace(/^["']|["']$/g, '')))
    },
  },
  {
    id: 'apply',
    label: () => t('改动生效'),
    claims(c, ctx) {
      if (c.kind === 'panel') return c.panel === 'request_build'
      if (c.kind !== 'shell' || !c.command) return false
      const prog = c.command.program
      return (
        ctx.customTools.some((x) => x.role === 'build' && sigMatches(x, prog)) ||
        (c.command.category === 'build' && UE_BUILD.test(prog))
      )
    },
  },
]

/** 这次调用归哪个能力（第一个认领的说了算）；都不归时没有 */
export const capabilityOf = (call: ToolCall, ctx: ClaimCtx): CapabilityId | undefined =>
  CAPABILITIES.find((c) => c.claims(call, ctx))?.id
