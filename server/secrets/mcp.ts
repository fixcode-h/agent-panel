/**
 * MCP 工具的环境变量、请求头里的令牌怎么交给页面、怎么收回来（格式和对应关系在 shared/setting-fields/secrets.ts）。
 * 以前列表接口把原文整份给页面，编辑框里明文摆着。现在和设置里的密钥一样只给末四位；
 * 启动 CLI、测试连接、导入用的都是服务端存着的原文，遮过的在接口这一层就换回去，不会走到那里
 */
import type { McpOverview, McpServer } from '../../shared/library.ts'
import type { ProjectMcpDetected } from '../../shared/projects/mcp.ts'
import { t } from '../../shared/i18n.ts'
import { hasMask, isMasked, knownValue, maskSecret } from '../../shared/setting-fields/secrets.ts'
import { SecretLost } from './fields.ts'
import { isSecretSpot, maskTexts, restoreTexts, secretValue, spotsOf } from './spots.ts'

type Table = Record<string, string>

/**
 * 环境变量、请求头的这一项要不要遮。按名字和内容认、不整列都遮：工具集、日志级别、项目目录这些用户要看着改。
 * 值里夹着密钥的（一段 JSON、数据库连接串、带 api_key 的地址）也算
 */
export const secretField = (key: string, value: string): boolean =>
  secretValue(key, value) || spotsOf([value]).some((s) => s.value !== value && isSecretSpot(s))

const maskField = (key: string, value: string) => (secretField(key, value) ? maskSecret(value) : value)
const maskTable = (t: Table): Table => Object.fromEntries(Object.entries(t).map(([k, v]) => [k, maskField(k, v)]))

/** 交给页面的条目：密钥只留末四位，启动命令、参数和地址只遮里面写着密钥的那一段 */
const pageServer = <T extends McpServer>(s: T): T => {
  const [command, ...args] = maskTexts([s.command, ...s.args])
  return { ...s, command, args, url: maskTexts([s.url])[0], env: maskTable(s.env), headers: maskTable(s.headers) }
}

export const pageMcp = <T extends Pick<McpOverview, 'servers'>>(o: T): T => ({
  ...o,
  servers: o.servers.map(pageServer),
})

/** 配置文件里这一条的原文（JSON）：各家字段不一样，每一层都照同一套认；`*_env_var` 写的是变量名，不是值 */
function maskRaw(raw: string): string {
  // 最外层是地址、启动命令：和条目里一样只遮写着密钥的那一段；里面的是环境变量、请求头的表，整个值一起遮
  const part = (key: string, value: string) => {
    const [masked] = maskTexts([value])
    return masked === value ? maskField(key, value) : masked
  }
  const walk = (o: object, mask = maskField): object =>
    Object.fromEntries(
      Object.entries(o).map(([k, v]) => {
        if (typeof v === 'string') return [k, /env_?var$/i.test(k) ? v : mask(k, v)]
        if (Array.isArray(v)) return [k, v.every((x) => typeof x === 'string') ? maskTexts(v) : v]
        return [k, v && typeof v === 'object' ? walk(v) : v]
      }),
    )
  return JSON.stringify(walk(JSON.parse(raw), part), null, 2)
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
  const line = (s: McpServer) => [s.command, ...s.args]
  const [command, ...args] = restoreTexts(line(sv), known.map(line), t('参数'))
  const [url] = restoreTexts(
    [sv.url],
    known.map((k) => [k.url]),
    t('地址'),
  )
  return { ...sv, command, args, url, env: fill('env'), headers: fill('headers') }
}

/** 连不上的原因会给页面看、记进日志，有的把地址、参数原样带出来（带账号密码的地址 fetch 直接拒绝）：换成遮过的 */
export function hideMcpSecrets(text: string, sv: McpServer): string {
  const table = [...Object.entries(sv.env), ...Object.entries(sv.headers)].filter(([k, v]) => secretField(k, v))
  const spots = [...spotsOf([sv.command, ...sv.args]), ...spotsOf([sv.url])].filter(isSecretSpot)
  return (
    [...table.map(([, v]) => v), ...spots.map((s) => s.value)]
      .map((v) => v.replace(/^(?:Bearer|Basic|Token)\s+/i, ''))
      // 太短的到处都是，换了反而看不懂报错
      .filter((v) => v.length > 5)
      .sort((a, b) => b.length - a.length)
      .reduce((out, v) => out.replaceAll(v, maskSecret(v)), text)
  )
}
