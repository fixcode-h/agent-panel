/**
 * CLI 定义里的 takeover：这个 CLI 能不能只挂面板给的 MCP 服务（外部服务经面板代理时用，ADR 0085）。代码按字段走，不按 CLI 名字分支。
 *
 * - mcpOnlyPanel：能只用面板给的 MCP 服务；没实测过的按不能；
 * - mcpOnlyArgs：做到这一点的启动参数（Claude Code 的 --strict-mcp-config），开着代理、面板服务接上时才加。
 *
 * 以前还有「能不能改写、代答」这些工具网关查找接管用的字段，2026-12-23 跟着查找接管删掉了（ADR 0084 文末）；
 * 用户自己写的 CLI 定义里还留着它们也照常读，多出来的字段不认
 */
import { z } from 'zod'

export const CliTakeover = z.object({
  mcpOnlyPanel: z.boolean().default(false),
  mcpOnlyArgs: z.array(z.string()).default([]),
  why: z.string().default(''),
})
export type CliTakeover = z.infer<typeof CliTakeover>

export const DEFAULT_TAKEOVER: CliTakeover = CliTakeover.parse({})
