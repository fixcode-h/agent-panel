import type { McpStore } from '../cli-spec.ts'
import type { McpServer } from '../library.ts'
import { mcpServerObject, tomlKey, tomlValue } from './inject.ts'

/**
 * 手动把一个 MCP 条目装进某个 CLI（用户 2026-12-06「MCP 页提供手动安装」）：给用户复制的命令和配置文件片段。
 * 条目的写法和面板自己写全局配置是同一份（mcpServerObject / tomlBlock），命令模板取 CLI 定义的 mcpStore.manual。
 */
export interface ManualInstall {
  /** CLI id；空串是「其他 Agent」的通用写法 */
  cli: string
  /** 页签上的名字 */
  label: string
  name: string
  /** 一行安装命令；这个 CLI 没有加 MCP 的命令（或条目不是 stdio）时没有 */
  command?: string
  /** 全局配置文件 */
  file: string
  format: 'json' | 'toml'
  /** 要合并进配置文件的片段 */
  snippet: string
}

const q = (v: string) => JSON.stringify(v)

/** TOML 里一个条目的整节（[mcp_servers.名字] 加 env / 请求头子表）；extra 是要多写进这一节的字段（挂载时的放行、超时） */
export function tomlBlock(sv: McpServer, s: McpStore, extra: Record<string, unknown> = {}) {
  const lines = [`[${s.key}.${tomlKey(sv.name)}]`]
  const table = (name: string, rec: Record<string, string>) =>
    Object.keys(rec).length
      ? [
          '',
          `[${s.key}.${tomlKey(sv.name)}.${name}]`,
          ...Object.entries(rec).map(([k, v]) => `${tomlKey(k)} = ${q(v)}`),
        ]
      : []
  // 子表后面不能再写这一节自己的字段，所以多出来的排在 env / 请求头前面
  const more = Object.entries(extra).map(([k, v]) => `${tomlKey(k)} = ${tomlValue(v)}`)
  if (sv.transport === 'stdio') {
    lines.push(`command = ${q(sv.command)}`)
    if (sv.args.length) lines.push(`args = [${sv.args.map(q).join(', ')}]`)
    lines.push(...more, ...table('env', sv.env))
  } else {
    lines.push(`${s.urlKey} = ${q(sv.url)}`)
    lines.push(...more, ...table(s.headersKey, sv.headers))
  }
  return lines.join('\n')
}

/**
 * 命令行里的一个参数：带空白或特殊字符的用双引号包起来。
 * 只用双引号是因为 cmd、PowerShell、bash 都认它（Windows 路径的反斜杠在三者的双引号里都原样保留）
 */
export function shellArg(a: string) {
  return a && !/[\s"'&|<>^;()$`%!]/.test(a) ? a : `"${a.replace(/(["\\$`])/g, (m) => (m === '\\' ? m : `\\${m}`))}"`
}

export function manualInstall(
  cli: { id: string; name: string; command: string; mcpStore: McpStore },
  sv: McpServer,
  file: string,
): ManualInstall {
  const s = cli.mcpStore
  const snippet =
    s.format === 'toml' ? tomlBlock(sv, s) : JSON.stringify({ [s.key]: { [sv.name]: mcpServerObject(sv, s) } }, null, 2)
  const m = s.manual
  const command =
    m && sv.transport === 'stdio'
      ? m.stdio
          .replace('{bin}', cli.command)
          .replace('{name}', shellArg(sv.name))
          .replace(
            '{env}',
            Object.entries(sv.env)
              .map(([k, v]) => m.env.replace('{kv}', shellArg(`${k}=${v}`)))
              .join(' '),
          )
          .replace('{cmd}', [sv.command, ...sv.args].map(shellArg).join(' '))
          .replace(/ {2,}/g, ' ')
      : undefined
  return { cli: cli.id, label: cli.name, name: sv.name, file, format: s.format, snippet, ...(command && { command }) }
}

/** 其他 Agent（Cursor、Windsurf……）：最通用的 mcpServers 写法，只有 command / args / env */
export function genericInstall(sv: McpServer, label: string): ManualInstall {
  const o =
    sv.transport === 'stdio'
      ? {
          command: sv.command,
          ...(sv.args.length && { args: sv.args }),
          ...(Object.keys(sv.env).length && { env: sv.env }),
        }
      : { url: sv.url, ...(Object.keys(sv.headers).length && { headers: sv.headers }) }
  return {
    cli: '',
    label,
    name: sv.name,
    file: '',
    format: 'json',
    snippet: JSON.stringify({ mcpServers: { [sv.name]: o } }, null, 2),
  }
}
