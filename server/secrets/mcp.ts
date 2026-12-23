/**
 * MCP 工具的环境变量、请求头里的令牌怎么交给页面、怎么收回来（格式和对应关系在 shared/setting-fields/secrets.ts）。
 * 以前列表接口把原文整份给页面，编辑框里明文摆着。现在和设置里的密钥一样只给末四位；
 * 启动 CLI、测试连接、导入用的都是服务端存着的原文，遮过的在接口这一层就换回去，不会走到那里
 */
import type { McpOverview, McpServer } from '../../shared/library.ts'
import type { ProjectMcpDetected } from '../../shared/projects/mcp.ts'
import { hasMask, isMasked, knownValue, maskSecret } from '../../shared/setting-fields/secrets.ts'
import { secretEnv, SecretLost } from './fields.ts'

type Table = Record<string, string>

/** 在设置那套名字之外多认的：Authorization / X-Auth、GITHUB_PAT、DB_PASS。CREDENTIALS 不认，那多半是文件路径 */
const MORE_NAMES = /(^|_)(AUTHORIZATION|AUTH|PAT|PASS|PASSPHRASE)$/i
/** `${VAR}`、`${env:VAR}`：引用环境变量，本身不是密钥。`${VAR:-默认值}` 不算，默认值可能就是真的 */
const REFERENCE = /\$\{(?:\w+:)?\w[\w.-]*\}/g

/**
 * 这一项要不要遮。按名字和内容认、不整列都遮：工具集、日志级别、项目目录这些用户要看着改。
 * 认的办法和设置里 CLI 的环境变量是同一套，请求头的名字（X-Api-Key）换成下划线再认
 */
export function secretField(key: string, value: string): boolean {
  // 引用换成一个空位再看还剩什么：`${TOKEN}`、`Bearer ${TOKEN}` 去掉以后什么都不剩
  const literal = value.replace(REFERENCE, ' ')
  if (!/[\p{L}\p{N}]/u.test(literal.trim().replace(/^(?:Bearer|Basic|Token)$/i, ''))) return false
  const name = key.replaceAll('-', '_')
  return /^Bearer\s/i.test(literal) || MORE_NAMES.test(name) || secretEnv(name, literal)
}

const maskTable = (t: Table): Table =>
  Object.fromEntries(Object.entries(t).map(([k, v]) => [k, secretField(k, v) ? maskSecret(v) : v]))

/** 交给页面的条目：密钥只留末四位 */
const pageServer = <T extends McpServer>(s: T): T => ({ ...s, env: maskTable(s.env), headers: maskTable(s.headers) })

export const pageMcp = <T extends Pick<McpOverview, 'servers'>>(o: T): T => ({
  ...o,
  servers: o.servers.map(pageServer),
})

/** 配置文件里这一条的原文（JSON）：各家字段不一样，每一层都照同一套认；`*_env_var` 写的是变量名，不是值 */
function maskRaw(raw: string): string {
  const walk = (o: object): object =>
    Object.fromEntries(
      Object.entries(o).map(([k, v]) => {
        if (typeof v === 'string') return [k, !/env_?var$/i.test(k) && secretField(k, v) ? maskSecret(v) : v]
        return [k, v && typeof v === 'object' && !Array.isArray(v) ? walk(v) : v]
      }),
    )
  return JSON.stringify(walk(JSON.parse(raw)), null, 2)
}

/** 项目里识别到的：条目和原文都要遮，原文在用 AI 排查时会原样带过去 */
export const pageDetectedMcp = (list: ProjectMcpDetected[]): ProjectMcpDetected[] =>
  list.map((d) => ({ ...d, server: pageServer(d.server), raw: maskRaw(d.raw) }))

/**
 * 页面交回来的条目：遮过的换回 known 里的原文（known 是存着的同名条目，前面的优先）。
 * 对不上的、圆点改残了的抛错，写清是哪一项：不能把圆点存下来，也不能拿它去连
 */
export function withStoredSecrets(sv: McpServer, known: McpServer[]): McpServer {
  const list = (t: Table) => Object.entries(t).map(([key, value]) => ({ key, value }))
  const fill = (field: 'env' | 'headers'): Table => {
    const now = list(sv[field])
    return Object.fromEntries(
      now.map(({ key, value }) => {
        // 本来就带圆点、没改过的普通值不算
        if (!hasMask(value) || known.some((k) => k[field][key] === value)) return [key, value]
        for (const k of isMasked(value) ? known : []) {
          const raw = knownValue(list(k[field]), now, key, value)
          if (raw !== undefined) return [key, raw]
        }
        throw new SecretLost(key)
      }),
    )
  }
  return { ...sv, env: fill('env'), headers: fill('headers') }
}
