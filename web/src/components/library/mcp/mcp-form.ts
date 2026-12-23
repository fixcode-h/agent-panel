import { McpServer } from '@shared/library'
import type { McpDraft } from '@shared/mcp-json'
import { joinArgs, splitArgs } from '@/lib/utils'

/** MCP 编辑弹窗里各输入框的内容：参数是一行字、环境变量和请求头一行一个，保存时再拆开 */
export interface McpForm {
  transport: McpServer['transport']
  command: string
  args: string
  env: string
  url: string
  headers: string
}

const toLines = (r: Record<string, string>, sep: string) =>
  Object.entries(r)
    .map(([k, v]) => `${k}${sep}${v}`)
    .join('\n')
const fromLines = (s: string, sep: string) =>
  Object.fromEntries(
    s
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean)
      .map((l) => {
        const i = l.indexOf(sep)
        return i < 0 ? [l, ''] : [l.slice(0, i).trim(), l.slice(i + sep.length).trim()]
      }),
  )

export const formOf = (s?: Omit<McpDraft, 'name'>): McpForm => ({
  transport: s?.transport ?? 'stdio',
  command: s?.command ?? '',
  args: joinArgs(s?.args ?? []),
  env: toLines(s?.env ?? {}, '='),
  url: s?.url ?? '',
  headers: toLines(s?.headers ?? {}, ': '),
})

export const serverOf = (name: string, f: McpForm): McpServer => ({
  name,
  transport: f.transport,
  command: f.command.trim(),
  args: splitArgs(f.args),
  env: fromLines(f.env, '='),
  url: f.url.trim(),
  headers: fromLines(f.headers, ':'),
})

export const nameOk = (name: string) => McpServer.shape.name.safeParse(name).success

export const formOk = (name: string, f: McpForm) =>
  nameOk(name) && (f.transport === 'stdio' ? !!f.command.trim() : /^https?:\/\//.test(f.url.trim()))

/** 列表里一行说清它是什么：地址，或者启动命令带参数 */
export const mcpSummary = (s: McpServer) => (s.transport === 'http' ? s.url : `${s.command} ${joinArgs(s.args)}`.trim())
