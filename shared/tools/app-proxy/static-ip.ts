/** 静态 IP：把服务商给的一行（各种写法）拆成地址、端口、账号、密码 */
import type { StaticProtocol } from './schema.ts'

export interface StaticLine {
  host: string
  port: number
  user: string
  password: string
  /** 写了 socks5:// 或 http:// 才有；没写由检测认出来 */
  protocol: StaticProtocol | ''
}

const SCHEME: Record<string, StaticProtocol> = {
  socks: 'socks5',
  socks5: 'socks5',
  socks5h: 'socks5',
  http: 'http',
  https: 'https',
}

const portOf = (s: string) => {
  const n = /^\d{1,5}$/.test(s) ? Number(s) : 0
  return n >= 1 && n <= 65535 ? n : 0
}
const isHost = (s: string) => /^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$/i.test(s) && !/^\d{1,5}$/.test(s)
const decode = (s: string) => {
  try {
    return decodeURIComponent(s)
  } catch {
    // 密码里带裸的 % 时不是网址编码，按原样用
    return s
  }
}

/**
 * 认得的写法：`IP:端口:账号:密码`、`IP:端口`、`账号:密码@IP:端口`、`账号:密码:IP:端口`、前面带 socks5:// 或 http://，
 * 分隔符换成空格、竖线、制表符也行。密码里带冒号时，多出来的都算密码。拆不出来返回 null
 */
export function parseStaticLine(input: string): StaticLine | null {
  let s = input.trim().split(/\r?\n/)[0]?.trim() ?? ''
  let protocol: StaticProtocol | '' = ''
  const scheme = /^([a-z0-9]+):\/\//i.exec(s)
  if (scheme) {
    protocol = SCHEME[scheme[1]!.toLowerCase()] ?? ''
    if (!protocol) return null
    s = s.slice(scheme[0].length).replace(/\/+$/, '')
  }
  const at = s.lastIndexOf('@')
  if (at > 0) {
    const [host = '', port = ''] = s.slice(at + 1).split(':')
    const auth = s.slice(0, at)
    const c = auth.indexOf(':')
    const p = portOf(port)
    if (!isHost(host) || !p) return null
    return {
      host,
      port: p,
      user: decode(c < 0 ? auth : auth.slice(0, c)),
      password: c < 0 ? '' : decode(auth.slice(c + 1)),
      protocol,
    }
  }
  const parts = (s.includes(':') ? s.split(':') : s.split(/[\s|,;]+/)).map((x) => x.trim())
  const [a = '', b = '', c = '', ...rest] = parts
  if (isHost(a) && portOf(b)) return { host: a, port: portOf(b), user: c, password: rest.join(':'), protocol }
  // 有的服务商把账号密码写在前面
  const [d = ''] = rest
  if (rest.length === 1 && isHost(c) && portOf(d)) return { host: c, port: portOf(d), user: a, password: b, protocol }
  return null
}

/** 一次粘贴好几行：一行一个，空行跳过，重复的只留一个；拆不开的原样放进 bad，让人看到是哪几行 */
export function parseStaticLines(input: string): { list: StaticLine[]; bad: string[] } {
  const list: StaticLine[] = []
  const bad: string[] = []
  for (const line of input.split(/\r?\n/).filter((x) => x.trim())) {
    const got = parseStaticLine(line)
    if (!got) bad.push(line.trim())
    else if (!list.some((x) => x.host === got.host && x.port === got.port && x.user === got.user)) list.push(got)
  }
  return { list, bad }
}
