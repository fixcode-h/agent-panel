import { hostname } from 'node:os'
import type { HookFacts } from '../../shared/hooks/index.ts'
import { commandsOf, type ShellCommand } from '../../shared/shell/commands.ts'
import { hasTrait } from '../../shared/shell/traits/index.ts'
import { isLocalHost } from '../hosts.ts'

/**
 * 面板接口守卫：Agent 用命令访问面板自己正在用的端口时拦下（ADR 0011 的 2026-12-23 更新）。
 * 本机的程序都能调面板的接口，面板分不清是用户在页面上点的还是 Agent 用 curl 调的：以前一条 curl 就能打开「我不在」、
 * 替用户点掉授权卡。这一条防的是模型图省事走捷径，不是安全隔离，真要绕总有办法；所以只认命令里明写着的地址，
 * 认不准的（跑脚本文件、别的机器上的、只是提到网址）不拦。
 *
 * 面板给 Agent 用的回调都不经过命令工具，拦不到它们：CLI 的 MCP 客户端、钩子和权限回答走 /api/mcp/（server/ask-mcp.ts），
 * 插件的 MCP 走 /api/plugins/mcp/（server/plugins/mcp.ts），由 CLI 进程自己发请求；浏览器扩展走 /api/bridge/，由浏览器发。
 * 前两条地址带着这一轮的令牌，是交给 Agent 用的，写在命令里也不拦
 */

/** 发请求的程序：参数里直接写地址 */
// 模块状态：常量，加载后不改
const CLIENTS = new Set([
  ...['curl', 'wget', 'http', 'https', 'xh'],
  ...['invoke-webrequest', 'iwr', 'invoke-restmethod', 'irm'],
])

/** 这些选项后面跟的是要发的内容、来源页、代理、存到哪，不是要访问的地址 */
const NOT_TARGET =
  /^(-[dFHeAxou]|--(data(-\w+)*|json|form(-string)?|header|referer|user-agent|proxy|output|user|post-data|body-data)|-([Bb]ody|[Hh]eaders|[Oo]ut[Ff]ile|[Pp]roxy|[Uu]ser[Aa]gent))$/

/** 解释器的「直接跑这段代码」：python -c、node -e / -p、perl -e、php -r、deno / bun eval */
const CODE_FLAG = /^(-[a-z]*[cepr]|--eval|--print|eval)$/

/** 代码里在发请求：只把网址打印出来、写进文件的不算 */
const REQUESTS =
  /\bfetch\(|urlopen|urlretrieve|\brequests?\b|httpx|aiohttp|axios|undici|HTTPConnection|create_connection|\bhttps?\.get\(|\bconnect\(|WebSocket\(|Net::HTTP|LWP|file_get_contents|curl_|WebClient|WebRequest|HttpClient/

/** 交给 Agent 用的回调地址，见文件头 */
const CALLBACK = /^\/api\/(plugins\/)?mcp\//

const panelPort = () => String(process.env.PORT || 8787)

/** 指的是不是这台电脑：面板只听本机，写本机名的多半连不上，但意思一样 */
function thisMachine(host: string): boolean {
  const h = host.toLowerCase().replace(/\.$/, '')
  const me = hostname().toLowerCase()
  return isLocalHost(h) || /^127\./.test(h) || h === '0.0.0.0' || h === '[::]' || h === me || h === `${me}.local`
}

/** 这个地址指着面板时返回它的路径；不是返回 undefined。curl 允许不写 http:// */
function panelPath(raw: string): string | undefined {
  const s = /^[("'\s]*([^\s"'`()\\;,]+)/.exec(raw)?.[1] ?? ''
  const url = /^https?:\/\//i.test(s) ? s : /^(\[[^\]]+\]|[\w.-]+):\d+(?=[/?#]|$)/.test(s) ? `http://${s}` : ''
  if (!url) return undefined
  try {
    const u = new URL(url)
    const port = u.port || (u.protocol === 'https:' ? '443' : '80')
    return port === panelPort() && thisMachine(u.hostname) ? u.pathname : undefined
  } catch {
    return undefined
  }
}

/**
 * 先把地址存进变量再拼的写法：`BASE=http://…; curl "$BASE/api"`、PowerShell 的 `$b='…'; irm "$b/api"`、
 * 代码里的 `const port=8787`。只认同一条命令里写死的值，从别处来的照原样留着（也就认不出，不拦）
 */
function filler(command: string): (s: string) => string {
  const vars = new Map<string, string>()
  const fill = (s: string) =>
    s.replace(/\$?\{(\w+)\}|\$(\w+)/g, (all, a?: string, b?: string) => vars.get((a ?? b)!) ?? all)
  for (const m of command.matchAll(/(?:^|[\s;&|({"'])\$?(\w+)\s*=\s*(?:"([^"\n]*)"|'([^'\n]*)'|([^\s;&|"',)]+))/g))
    vars.set(m[1], fill(m[2] ?? m[3] ?? m[4] ?? ''))
  return fill
}

/** 发请求的程序：参数里有没有指着面板的地址 */
function clientPath(c: ShellCommand, fill: (s: string) => string): string | undefined {
  for (const [i, arg] of c.args.entries()) {
    if (NOT_TARGET.test(c.args[i - 1] ?? '')) continue
    const path = panelPath(fill(arg.replace(/^--?(url|uri)[=:]/i, '')))
    if (path !== undefined) return path
  }
  return undefined
}

/** 一段代码：在发请求，并且明写着面板的地址（整个网址，或者分开写的主机和端口） */
function codePath(code: string): string | undefined {
  if (!REQUESTS.test(code)) return undefined
  for (const m of code.matchAll(/https?:\/\/[^\s"'`)\\]+/gi)) {
    const path = panelPath(m[0])
    if (path !== undefined) return path
  }
  const pair = [...code.matchAll(/["']([\w.:-]+)["']\s*,\s*["']?(\d+)/g)].some(
    (m) => m[2] === panelPort() && thisMachine(m[1]),
  )
  const host = /\bhost(?:name)?["']?\s*[:=]\s*["']([^"']+)/.exec(code)?.[1]
  const port = /\bport["']?\s*[:=]\s*["']?(\d+)/.exec(code)?.[1]
  if (!pair && !(host && thisMachine(host) && port === panelPort())) return undefined
  return /["'`](\/[^"'`\s]*)/.exec(code)?.[1] ?? '/'
}

/** 命令在访问面板的哪个路径；没有返回 undefined */
function visited(command: string): string | undefined {
  // ssh 后面的命令在别的机器上跑，它的 localhost 不是这台
  if (/(^|[\s;&|(])ssh(\.exe)?\s/i.test(command)) return undefined
  const fill = filler(command)
  const cmds = commandsOf(command).filter((c) => !c.guess)
  // PowerShell 调 .NET 发请求：一整句不是「程序 + 参数」，按代码看原文
  const dotnet = cmds.some((c) => /^new-object$/.test(c.prog) && /WebClient|HttpClient/i.test(c.args.join(' ')))
  for (const c of cmds) {
    let path: string | undefined
    if (CLIENTS.has(c.prog)) path = clientPath(c, fill)
    else if (hasTrait(c.prog, 'script')) {
      const at = c.args.findIndex((a) => CODE_FLAG.test(a))
      path = codePath(fill([at < 0 ? '' : (c.args[at + 1] ?? ''), c.input ?? c.from?.input ?? ''].join('\n')))
    } else if (dotnet || /^\$?\w*\s*=?\s*\[(System\.)?Net\./i.test(c.text)) path = codePath(`WebClient ${fill(c.text)}`)
    if (path !== undefined && !CALLBACK.test(path)) return path
  }
  return undefined
}

/** 按访问的是什么指路：要用户自己点的说清楚，其余的指到面板动作 */
function guide(path: string): string {
  if (/^\/api\/(asks|tasks\/[^/]+\/requests)\//.test(path))
    return '授权卡、提问和确认只能由用户自己在页面上点：停下来等用户回答，不要替用户点。'
  if (/^\/api\/away\b/.test(path))
    return '「我不在」只能由用户自己在页面上开关（开着时面板会替用户回答提问）：需要用户决定的事就提问，等用户回答。'
  return '要操作面板本身（改设置、停任务、打开页面）并且是用户要求的：先用 app_actions 查动作，再用 app_do 执行（不在工具清单里就经 more_tools 调）；看别的对话进行到哪用面板给你的工具。没有对应的动作就告诉用户在页面上哪里操作。'
}

export function panelPortDeny(facts: HookFacts): string {
  if (facts.tool?.kind !== 'shell') return ''
  const command = String(facts.tool.input.command ?? '')
  // 绝大多数命令里没有这个端口号，不用往下拆
  if (!command.includes(panelPort())) return ''
  const path = visited(command)
  if (path === undefined) return ''
  return `【面板】这条命令访问的是 Agent 面板自己的接口（本机 ${panelPort()} 端口的 ${path.slice(0, 80)}），Agent 不用命令操作面板：从接口进来的，面板分不清是不是用户点的。${guide(path)}要试的是你自己起的服务（包括从源码起的面板）就换一个端口起，别的端口不拦。`
}
