/**
 * 「远程桌面（frp）」的纯逻辑：版本和校验值、frps / frpc 配置、映射校验、安全组规则、frpc 日志归类、.rdp 文件。
 * 服务端、网页、演示后端共用这一份（不在演示里另写）。
 */
import { t } from '../../i18n.ts'
import { stripAnsi } from '../../ansi.ts'
import type { FrpConfig, FrpMapping, FrpsDiff } from './schema.ts'

/**
 * 版本固定：frpc 和 frps 用同一版最稳，升级时两边一起换。
 * 校验值取自官方发布页 frp_sha256_checksums.txt；写死比再下一份校验文件可靠（镜像可以连校验文件一起换掉）
 */
export const FRP_VERSION = '0.72.0'
export const FRP_SHA256: Record<string, string> = {
  'frp_0.72.0_linux_amd64.tar.gz': 'daf719b32ca2778770bb92955e231a07414d754378b9af328aa2642862479804',
  'frp_0.72.0_linux_arm64.tar.gz': '02180b857480302fd934e9ddbd50fe2f73229f99062f88756abc6de9df5e95cf',
  'frp_0.72.0_darwin_amd64.tar.gz': '60439dc6bf794c4182a1a4cac147d642f839d55201607208979eb23aecd09be9',
  'frp_0.72.0_darwin_arm64.tar.gz': '6e8576c5b6b9914a86850f6ff4fb81c5a09e706f91f70f64d5f398558bdc9db8',
  'frp_0.72.0_windows_amd64.zip': '5197c1b69564089cdc229fc1260a0e25db1e722b1b7db45fe1542c3c43edf9ae',
  'frp_0.72.0_windows_arm64.zip': 'e4b83b66c4045971dd9a47cdef16dd02af471aaa6667dd303e63b1a669162927',
}

/** 服务器上用的名字：和用户自己装的 frps 分开，不覆盖它（沿用外部访问时的名字，老服务器上重装会直接接管） */
export const REMOTE_BIN = '/usr/local/bin/agent-panel-frps'
export const REMOTE_DIR = '/etc/agent-panel-frp'
export const REMOTE_SERVICE = 'agent-panel-frps'
/** 面板装进 authorized_keys 的公钥行带这个注释，撤销时按它删 */
export const KEY_COMMENT = 'agent-panel-frp'
/** 自动放行时写进安全组规则的描述：删映射时只删带这个描述的 */
export const RULE_DESC = 'agent-panel-frp'

/** frp 发布包：os 用 frp 自己的叫法（linux / darwin / windows） */
export function frpAsset(os: string, arch: string, version = FRP_VERSION) {
  const a = arch === 'arm64' || arch === 'aarch64' ? 'arm64' : arch === 'x64' || arch === 'x86_64' ? 'amd64' : ''
  const o = os === 'win32' || os === 'windows' ? 'windows' : os === 'darwin' ? 'darwin' : os === 'linux' ? 'linux' : ''
  if (!a || !o) return undefined
  const dir = `frp_${version}_${o}_${a}`
  const name = `${dir}${o === 'windows' ? '.zip' : '.tar.gz'}`
  return {
    dir,
    name,
    platform: `${o}_${a}`,
    url: `https://github.com/fatedier/frp/releases/download/v${version}/${name}`,
  }
}

/** TOML 字符串：JSON 的转义规则和 TOML 基本字符串兼容 */
export const tomlString = (s: string) => JSON.stringify(s)

export const proxyName = (id: string) => `agent-panel-m-${id}`

/** 默认那条：远程桌面 3389 → 端口段的第一个 */
export function defaultMappings(portStart: number): FrpMapping[] {
  return [
    {
      id: 'rdp',
      name: t('远程桌面'),
      type: 'tcp',
      localIP: '127.0.0.1',
      localPort: 3389,
      remotePort: portStart,
      enabled: true,
    },
  ]
}

/** 配置本身哪里不对（端口段、IP），空串 = 没问题 */
export function configError(c: Pick<FrpConfig, 'host' | 'bindPort' | 'portStart' | 'portEnd'>) {
  if (!c.host) return t('还没填云服务器的公网 IP')
  if (c.portStart > c.portEnd) return t('端口段的开始不能大于结束')
  if (c.portEnd - c.portStart > 1000) return t('端口段最多 1000 个端口')
  if (c.bindPort >= c.portStart && c.bindPort <= c.portEnd) return t('frpc 连接端口不能落在映射端口段里')
  return ''
}

/** 一条映射哪里不对；空串 = 没问题。端口要在端口段里，同协议不能重复 */
export function mappingError(m: FrpMapping, c: Pick<FrpConfig, 'portStart' | 'portEnd' | 'mappings'>) {
  if (m.remotePort < c.portStart || m.remotePort > c.portEnd)
    return t('服务器端口要在 {start}–{end} 之间', { start: String(c.portStart), end: String(c.portEnd) })
  if (c.mappings.some((o) => o.id !== m.id && o.enabled && o.remotePort === m.remotePort && o.type === m.type))
    return t('服务器端口 {port} 和别的映射重复', { port: String(m.remotePort) })
  return ''
}

/** 远程桌面那条（id 是 rdp，或本机端口 3389 的第一条） */
export const rdpMapping = (c: Pick<FrpConfig, 'mappings'>) =>
  c.mappings.find((m) => m.id === 'rdp') ?? c.mappings.find((m) => m.localPort === 3389)

/** frps.toml：只放行 frpc 连接端口和映射端口段，令牌泄露了也开不出别的端口 */
export function frpsConfig(c: Pick<FrpConfig, 'bindPort' | 'portStart' | 'portEnd' | 'tls'>, token: string) {
  return [
    `bindPort = ${c.bindPort}`,
    'auth.method = "token"',
    `auth.token = ${tomlString(token)}`,
    `allowPorts = [{ start = ${c.portStart}, end = ${c.portEnd} }]`,
    `transport.tls.force = ${c.tls ? 'true' : 'false'}`,
    '',
  ].join('\n')
}

/** 令牌在 frpc.toml 里写成环境变量模板，面板启动 frpc 时传进去：配置文件里没有明文 */
export const TOKEN_ENV = 'AGENT_PANEL_FRP_TOKEN'

export function frpcConfig(c: Pick<FrpConfig, 'host' | 'bindPort' | 'tls' | 'mappings' | 'portStart' | 'portEnd'>) {
  const maps = c.mappings.filter((m) => m.enabled && !mappingError(m, c))
  return [
    `serverAddr = ${tomlString(c.host)}`,
    `serverPort = ${c.bindPort}`,
    'auth.method = "token"',
    `auth.token = "{{ .Envs.${TOKEN_ENV} }}"`,
    `transport.tls.enable = ${c.tls ? 'true' : 'false'}`,
    // 第一次连不上（安全组没放行、网络抖动）也不退出，一直重试；状态在页面上显示
    'loginFailExit = false',
    // 输出要解析、显示在页面上：不要颜色控制符
    'log.disablePrintColor = true',
    '',
    ...maps.flatMap((m) => [
      '[[proxies]]',
      `name = ${tomlString(proxyName(m.id))}`,
      `type = ${tomlString(m.type)}`,
      `localIP = ${tomlString(m.localIP || '127.0.0.1')}`,
      `localPort = ${m.localPort}`,
      `remotePort = ${m.remotePort}`,
      'transport.useEncryption = true',
      '',
    ]),
  ].join('\n')
}

/** 服务器上读回来的 frps.toml 里我们关心的几项（只认我们自己写的格式） */
export function parseFrpsToml(text: string) {
  const num = (re: RegExp) => {
    const m = text.match(re)
    return m ? Number(m[1]) : undefined
  }
  const range = text.match(/allowPorts\s*=\s*\[\s*\{\s*start\s*=\s*(\d+)\s*,\s*end\s*=\s*(\d+)/)
  let token = ''
  const tm = text.match(/auth\.token\s*=\s*("(?:[^"\\]|\\.)*")/)
  if (tm)
    try {
      token = JSON.parse(tm[1]) as string
    } catch {
      token = ''
    }
  return {
    bindPort: num(/^\s*bindPort\s*=\s*(\d+)/m),
    portStart: range ? Number(range[1]) : undefined,
    portEnd: range ? Number(range[2]) : undefined,
    tls: /transport\.tls\.force\s*=\s*true/.test(text),
    token,
  }
}

const tail = (s: string) => (s ? `…${s.slice(-4)}` : '—')

/** 同步前的对比表：服务器上（读回来的）和本机要写的 */
export function frpsDiff(
  c: Pick<FrpConfig, 'bindPort' | 'portStart' | 'portEnd' | 'tls' | 'sourceCidr' | 'mappings'>,
  token: string,
  remote: { text: string; version: string },
): FrpsDiff {
  const missing = !remote.text.trim()
  const r = parseFrpsToml(remote.text)
  const range = (a?: number, b?: number) => (a && b ? `${a}–${b}` : '—')
  const rows = [
    { key: 'bindPort', label: t('frpc 连接端口'), server: String(r.bindPort ?? '—'), local: String(c.bindPort) },
    {
      key: 'ports',
      label: t('可映射的端口段'),
      server: range(r.portStart, r.portEnd),
      local: range(c.portStart, c.portEnd),
    },
    { key: 'token', label: t('连接令牌'), server: tail(r.token), local: tail(token) },
    {
      key: 'tls',
      label: t('强制 TLS'),
      server: missing ? '—' : r.tls ? t('开') : t('关'),
      local: c.tls ? t('开') : t('关'),
    },
    { key: 'version', label: t('frps 版本'), server: remote.version || '—', local: FRP_VERSION },
  ].map((x) => ({ ...x, changed: x.server !== x.local }))
  // 端口段比原来多出来的部分要新放行
  const newRules: string[] = []
  if (missing || r.bindPort !== c.bindPort) newRules.push(`TCP ${c.bindPort}`)
  if (missing || r.portStart !== c.portStart || r.portEnd !== c.portEnd)
    for (const rule of securityRules(c).slice(1)) newRules.push(`${rule.protocol.toUpperCase()} ${rule.ports}`)
  return {
    rows,
    missing,
    uploadBinary: remote.version !== FRP_VERSION,
    changed: rows.some((x) => x.changed),
    newRules,
  }
}

export interface SecurityRule {
  protocol: 'tcp' | 'udp'
  /** 阿里云的写法：7000/7000、33890/33899 */
  portRange: string
  /** 显示用：7000、33890–33899 */
  ports: string
  cidr: string
  purpose: string
}

/**
 * 安全组要放行的入方向规则：frpc 连接端口对所有地址开（有令牌 + TLS），映射端口段按用户填的访问来源；
 * 有 udp 映射时端口段也开 udp
 */
export function securityRules(c: Pick<FrpConfig, 'bindPort' | 'portStart' | 'portEnd' | 'sourceCidr' | 'mappings'>) {
  const seg = { portRange: `${c.portStart}/${c.portEnd}`, ports: `${c.portStart}–${c.portEnd}` }
  const out: SecurityRule[] = [
    {
      protocol: 'tcp',
      portRange: `${c.bindPort}/${c.bindPort}`,
      ports: String(c.bindPort),
      cidr: '0.0.0.0/0',
      purpose: t('frpc 连接'),
    },
    { protocol: 'tcp', ...seg, cidr: c.sourceCidr || '0.0.0.0/0', purpose: t('远程桌面等映射') },
  ]
  if (c.mappings.some((m) => m.enabled && m.type === 'udp'))
    out.push({ protocol: 'udp', ...seg, cidr: c.sourceCidr || '0.0.0.0/0', purpose: t('UDP 映射') })
  return out
}

/** 规则写成一段文字，给自己去控制台点的人复制 */
export const rulesText = (rules: SecurityRule[]) =>
  rules
    .map((r) =>
      t('入方向 · {proto} {ports}（{purpose}）· 授权对象 {cidr}', {
        proto: r.protocol.toUpperCase(),
        ports: r.ports,
        purpose: r.purpose,
        cidr: r.cidr,
      }),
    )
    .join('\n')

/** .rdp 文件：双击就连，不带密码 */
export function rdpFile(host: string, port: number) {
  return [`full address:s:${host}:${port}`, 'prompt for credentials:i:1', 'administrative session:i:0', ''].join('\r\n')
}

/** frpc 的一行日志去掉颜色控制符和「时间 [级别] [源文件]」前缀，只留给人看的部分 */
export function frpcLine(line: string) {
  return stripAnsi(line)
    .replace(/^\s*\d{4}-\d{2}-\d{2} [\d:.]+ \[\w\] (\[[^\]]*\.go:\d+\] )?/, '')
    .trim()
}

/** frpc 日志里是哪一条映射（id）；不是映射的行返回空 */
export function frpcMappingOf(line: string) {
  return line.match(/\[agent-panel-m-([a-z0-9]+)\]/)?.[1] ?? ''
}

export type FrpcEvent = 'login' | 'ok' | 'auth' | 'port' | 'local' | 'closed' | 'refused' | 'unreachable' | ''

/**
 * frpc 的输出归类。「connect to server error」后面跟的原因决定该让用户查什么，不能一律当成端口没放行：
 * closed = 连上了但握手就断（端口被别的程序占着、不是这版 frps）；refused = 服务器上没人在听（frps 没运行）；
 * unreachable = 超时、路由不通（安全组 / 防火墙没放行）
 */
export function frpcEvent(line: string): FrpcEvent {
  if (/login to server success/i.test(line)) return 'login'
  if (/start proxy success/i.test(line)) return 'ok'
  if (/token in login doesn't match|authorization failed|authentication/i.test(line)) return 'auth'
  if (/port not allowed|port already used|port unavailable/i.test(line)) return 'port'
  if (/connect to local service/i.test(line)) return 'local'
  if (!/connect to server error|login to the server failed|dial tcp|i\/o timeout/i.test(line)) return ''
  if (/session shutdown|\bEOF\b|connection reset|broken pipe/i.test(line)) return 'closed'
  if (/connection refused|actively refused|积极拒绝/i.test(line)) return 'refused'
  return 'unreachable'
}

/** frpc 事件翻成该去查什么 */
export function frpcHint(ev: FrpcEvent, c: Pick<FrpConfig, 'bindPort'>, line: string) {
  const port = String(c.bindPort)
  if (ev === 'auth') return t('frp 令牌和服务器上的不一致：点「同步参数」把本机的令牌写到服务器。{log}', { log: line })
  if (ev === 'port')
    return t('服务器端口不能用（被占用或不在允许的端口段里）：改映射端口，或「同步参数」更新端口段。{log}', {
      log: line,
    })
  if (ev === 'closed')
    return t(
      '已经连上服务器的 {port} 端口，但对方马上断开了：这个端口可能被别的程序（例如以前装的 frp）占着，在服务器上执行 sudo ss -ltnp | grep :{port} 看看。{log}',
      { port, log: line },
    )
  if (ev === 'refused')
    return t('服务器的 {port} 端口没有程序在监听：frps 没在运行，点「连通测试」看原因，或重新部署。{log}', {
      port,
      log: line,
    })
  return t('连不上服务器的 {port} 端口：多半是阿里云安全组没放行 TCP {port}。{log}', { port, log: line })
}
