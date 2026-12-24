/**
 * 一段文字里哪几处写着密钥：MCP 工具的启动参数（`--api-key xxx`、`--header "Authorization: Bearer xxx"`）和
 * 地址（`?api_key=xxx`、`//账号:密码@`）里，密钥只占其中一段，整段遮掉用户就看不出这条是什么、也没法改别的。
 * 切成「叫什么 → 值在哪一段」，只遮那一段，收回来时按名字和末四位换回原文。
 *
 * 遮之前和遮之后要切得一样，不然换不回来：遮过的（`••••1234`）一律整段算一处，不再往里切
 */
import { hasMask, isMasked, knownValue, maskSecret } from '../../shared/setting-fields/secrets.ts'
import { SECRET_NAME, secretText, SecretLost } from './fields.ts'

/** 在设置那套名字之外多认的：Authorization、GITHUB_PAT、DB_PWD（光一个 PWD 是当前目录）、API_KEYS、TOKEN1 */
const MORE_NAMES =
  /(^|_)(AUTHORIZATION|AUTH|PAT|PASS|PASSPHRASE|JWT)$|_PWD$|(KEYS|TOKENS|SECRETS|PASSWORDS)$|(KEY|TOKEN|SECRET)\d+$/i
/** 说的是密钥放在哪、叫什么，不是密钥：SSH_KEY_PATH、TOKEN_FILE、TOKEN_URL、API_KEY_HEADER */
const ABOUT = /_(PATH|FILE|DIR|URL|URI|ENDPOINT|HEADER|NAME|TYPE)$/i
const PASSWORD = /(PASSWORD|PASSWD|PASSPHRASE|(^|_)PASS|_PWD)$/i
/** 开关和认证方式：MCP_AUTH=oauth */
const SWITCH = /^(true|false|yes|no|on|off|none|oauth2?|basic|bearer|token)$/i
/** `${VAR}`、`${env:VAR}`：引用环境变量，本身不是密钥。`${VAR:-默认值}` 不算，默认值可能就是真的 */
const REFERENCE = /\$\{(?:\w+:)?\w[\w.-]*\}/g
const SCHEME = /^(?:Bearer|Basic|Token)$/i

function secretName(key: string): boolean {
  const name = key.replaceAll('-', '_')
  return !ABOUT.test(name) && (SECRET_NAME.test(name) || MORE_NAMES.test(name))
}

/** 整个值就是密钥：名字像、或者内容像 */
export function secretValue(key: string, value: string): boolean {
  // 引用换成一个空位再看还剩什么：`${TOKEN}`、`Bearer ${TOKEN}` 去掉以后什么都不剩
  const literal = value.replace(REFERENCE, ' ').trim()
  if (!/[\p{L}\p{N}]/u.test(literal.replace(SCHEME, '')) || SWITCH.test(literal)) return false
  // 纯数字是上限、端口（MAX_TOKENS=4096），密码除外
  if (/^\d+$/.test(literal) && !PASSWORD.test(key.replaceAll('-', '_'))) return false
  return /^Bearer\s/i.test(literal) || secretName(key) || secretText(literal)
}

export interface Spot {
  /** 叫什么：参数名、请求头名、地址参数名；没有名字可认的（位置参数、地址里的一节）是空串 */
  name: string
  /** 换回原文时按它对应：同名的编上号，没有名字的是第几个 */
  key: string
  value: string
  /** 在第几段文字的哪个位置 */
  i: number
  at: number
  /** 名字说明不了什么的（没有名字、地址里的参数），长得像随机串也算 */
  loose: boolean
}

/** 像随机串：够长，而且有一节字母数字混着连成一片；`mcp-server-postgres-v2-beta1` 这种名字不是 */
const looksRandom = (v: string) =>
  v.length >= 24 &&
  /^[\w-]+=*$/.test(v) &&
  v.split(/[-_]/).some((s) => s.length >= 12 && /\d/.test(s) && /[a-z]/i.test(s))

export const isSecretSpot = (s: Spot) => secretValue(s.name, s.value) || (s.loose && looksRandom(s.value))

/** 把几段文字（一条启动命令的各个参数、或者一个地址）切成一处处「名字 → 值」 */
export function spotsOf(texts: readonly string[]): Spot[] {
  const out: Spot[] = []
  const seen = new Map<string, number>()
  const add = (i: number, at: number, name: string, value: string, loose = false) => {
    // 不编号的话两个 --header 换回来时都会拿到第一个的
    const n = seen.get(name) ?? 0
    seen.set(name, n + 1)
    out.push({ name, key: n || !name ? `${name}#${n + 1}` : name, value, i, at, loose })
  }

  const url = (i: number, at: number, text: string) => {
    const host = /:\/\/(?:([^/\s:@]*)(?::([^/\s@]+))?@)?[^/?#\s]*/.exec(text)!
    const [whole, user, password] = host
    const login = at + host.index + 3
    if (password) add(i, login + user.length + 1, 'password', password)
    else if (user) add(i, login, '', user, true)
    const rest = host.index + whole.length
    for (const m of text.slice(rest).matchAll(/([?&#;])([\w.-]+)=([^&#\s]+)|\/([^/?#\s]+)/g)) {
      const value = m[3] ?? m[4]
      add(i, at + rest + m.index + m[0].length - value.length, m[2] ?? '', value, true)
    }
  }

  const cut = (i: number, at: number, key: string, text: string): void => {
    const inner = (m: RegExpExecArray | RegExpMatchArray, name: string, value: string) =>
      cut(i, at + m.index! + m[0].length - value.length, name, value)
    if (isMasked(text) || secretName(key)) return add(i, at, key, text)
    let m = /^(?:Bearer|Basic)\s+\S/i.exec(text)
    if (m) return add(i, at, 'Authorization', text)
    // JSON：参数里给一整份配置（引号可能又转义过一层）
    if (/^\W*[{[]/.test(text)) {
      const pairs = [...text.matchAll(/"([\w.-]+)\\*"\s*:\s*\\*"([^"\\]+)/g)]
      if (pairs.length) return pairs.forEach((p) => inner(p, p[1], p[2]))
    }
    // 数据库连接串：Server=…;Password=…
    if (/^[\w .-]+=[^;]*;/.test(text))
      return [...text.matchAll(/([^=;]+)=([^;]+)/g)].forEach((p) => inner(p, p[1].trim(), p[2]))
    // 等号后面还是等号的是 base64 的结尾
    m = /^-{0,2}([\w.-]+)=([^=][^]*)$/.exec(text)
    if (m) return inner(m, m[1], m[2])
    // `C:\…`、`https://…` 不是「名字: 值」
    m = /^([\w-]+):\s*([^\s\\/][^]*)$/.exec(text)
    if (m) return inner(m, m[1], m[2])
    if (/\s/.test(text.trim())) return words(i, at, text)
    if (/\w:\/\//.test(text)) return url(i, at, text)
    add(i, at, key, text, !key)
  }

  /** 前一个是 `--api-key` 或者没加引号拆开的 `Authorization: Bearer`，这一个就是它的值 */
  const nameFrom = (prev: string) =>
    /^(?:Bearer|Basic)$/i.test(prev)
      ? 'Authorization'
      : (/^-{1,2}([\w.-]+)$|^([\w-]+):$/.exec(prev)?.slice(1).find(Boolean) ?? '')
  const words = (i: number, at: number, text: string) => {
    let prev = ''
    for (const m of text.matchAll(/\S+/g)) {
      cut(i, at + m.index, m[0].startsWith('-') ? '' : nameFrom(prev), m[0])
      prev = m[0]
    }
  }

  texts.forEach((x, i) => {
    if (x) cut(i, 0, x.startsWith('-') ? '' : nameFrom(texts[i - 1] ?? ''), x)
  })
  return out
}

/** 命令行最多认多长：显示时只留一两百字 */
const COMMAND_MAX = 4000

const replace = (texts: readonly string[], spots: Spot[], fn: (s: Spot) => string) => {
  const out = [...texts]
  // 从后往前换，前面的位置才不会错开
  for (const s of [...spots].reverse())
    out[s.i] = out[s.i].slice(0, s.at) + fn(s) + out[s.i].slice(s.at + s.value.length)
  return out
}

/** 交给页面的：密钥那一段只留末四位 */
export const maskTexts = (texts: readonly string[]): string[] =>
  replace(texts, spotsOf(texts), (s) => (isSecretSpot(s) ? maskSecret(s.value) : s.value))

/**
 * 一整条命令行（进程面板、日志里显示的）：交给 CLI 的 MCP 配置是整段的 JSON / TOML，看不出信息，直接略去；
 * 其余照参数的规则遮。命令行里可能带着整段提示词，太长的先截掉
 */
export const maskCommandLine = (argv: string): string =>
  maskTexts([
    argv
      .replace(/(--mcp-config[= ])\S+/i, '$1…')
      .replace(/\{"mcpServers":.*/i, '{…}')
      .replace(/(mcp_servers)\.[^]*?(?=\s-{1,2}\w|$)/g, '$1.…')
      .slice(0, COMMAND_MAX),
  ])[0]

/** 页面交回来的：遮过的换回 known 里的原文，换不回去的抛错（label 是这一格在页面上叫什么） */
export function restoreTexts(texts: readonly string[], known: readonly (readonly string[])[], label: string): string[] {
  const now = spotsOf(texts)
  const stored = known.map((k) => spotsOf(k).filter(isSecretSpot))
  const out = replace(texts, now, (s) => {
    if (!isMasked(s.value)) return s.value
    for (const k of stored) {
      // 没有名字的按位置对不准，只认末四位一样的
      const raw = knownValue(s.name ? k : k.filter((x) => maskSecret(x.value) === s.value), now, s.key, s.value)
      if (raw !== undefined) return raw
    }
    return s.value
  })
  // 本来就带圆点、没改过的不算
  const lost = out.findIndex((x) => hasMask(x) && !known.some((k) => k.includes(x)))
  if (lost < 0) return out
  const name = now.find((s) => s.i === lost && hasMask(s.value))?.name
  throw new SecretLost(name || label)
}
