/**
 * 生成 mihomo 的配置（JSON 就是合法的 YAML）。
 *
 * 只有一条原则：名单里的程序进来的连接，除了指定的代理没有别的出路。所以——
 * - 每个程序一个本机 socks 监听，直接指到它自己的开关组 p-<程序>，不经过规则；
 * - 开关组只有两个选项：要走的代理、REJECT。关掉就切到 REJECT；
 * - 每个组都写 empty-fallback: REJECT。不写时 mihomo 在组里一个节点都没有的时候会退回「直连」，那就漏了；
 * - 规则只有一条 MATCH,REJECT。
 */
import { isNotice } from './areas.ts'
import type { AppProxyConfig, AppProxyNode, StaticProtocol, StaticProxy, SubProxy } from './schema.ts'

/** 组和代理的名字：页面和接口里只用 id，这些名字只在内核里出现 */
export const programGroup = (id: string) => `p-${id}`
/** 代理的开关：开 = 真的代理，关 = REJECT */
export const gateGroup = (id: string) => `gate-${id}`
/** 真的代理：订阅是一个挑节点的组，静态 IP 是一条出站 */
export const realProxy = (id: string) => `real-${id}`
/** 订阅的全部节点：只用来测速，没有连接会走它 */
export const allNodes = (id: string) => `all-${id}`
/** 检测入口：面板从这里连出去，核对出口 IP、试 UDP */
export const checkListener = (id: string) => `c-${id}`
export const REJECT = 'REJECT'

/** 测延迟用的地址：返回 204、内容为空，内核自己也默认用它 */
export const TEST_URL = 'https://www.gstatic.com/generate_204'

export interface KernelInput {
  config: AppProxyConfig
  /** 静态 IP 的密码，按代理 id */
  passwords: Record<string, string>
  /** 每个订阅的节点名（更新订阅时读出来的） */
  nodes: Record<string, Pick<AppProxyNode, 'name'>[]>
  controller: { port: number; secret: string }
  /** 每个代理一个本机入口（HTTP、SOCKS5 都行），面板经它核对网站看到的 IP */
  checkPorts: Record<string, number>
  /** 节点文件相对内核工作目录的路径 */
  subFile: (id: string) => string
  /** 测延迟访问哪个地址；不给用 TEST_URL */
  testUrl?: string
}

type Json = Record<string, unknown>

/** 节点名放进正则：反引号是 mihomo 分隔多条正则用的，换成任意一个字符 */
const escapeName = (s: string) => s.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&').replace(/`/g, '.')
const exactly = (names: string[]) => `^(?:${names.map(escapeName).join('|')})$`

/** 这个订阅现在能挑哪些节点：去掉公告，再按选的地区过滤 */
export function usableNodes<T extends Pick<AppProxyNode, 'name'> & { area?: string }>(p: SubProxy, nodes: T[]) {
  const real = nodes.filter((n) => !isNotice(n.name))
  return p.areas.length && p.mode === 'auto' ? real.filter((n) => p.areas.includes(n.area ?? '')) : real
}

function subGroup(p: SubProxy, nodes: (Pick<AppProxyNode, 'name'> & { area?: string })[], url: string): Json {
  const base = { name: realProxy(p.id), use: [p.id], url, interval: 300, 'empty-fallback': REJECT }
  const names = usableNodes(p, nodes).map((n) => n.name)
  // 一个能用的都没有：写一条谁也匹配不上的正则，让组变空、落到 REJECT
  const all = names.length ? exactly(names) : '^$'
  if (p.mode === 'pick' && p.node) {
    const mine = exactly([p.node])
    // 固定的节点排第一，断了按顺序用后面的；不许换时组里只有它一个
    if (p.autoNext) return { ...base, type: 'fallback', filter: `${mine}\`${all}`, 'max-failed-times': 2 }
    return { ...base, type: 'select', filter: mine }
  }
  return { ...base, type: 'url-test', filter: all, tolerance: 50, 'max-failed-times': 2 }
}

export function staticOutbound(
  name: string,
  p: Pick<StaticProxy, 'host' | 'port' | 'user'>,
  protocol: StaticProtocol,
  password: string,
  dialer: string,
): Json {
  return {
    name,
    type: protocol === 'socks5' ? 'socks5' : 'http',
    server: p.host,
    port: p.port,
    ...(p.user ? { username: p.user, password } : {}),
    // 静态 IP 那头不一定肯转 UDP，实际转不转由检测说了算（udp.ts）
    ...(protocol === 'socks5' ? { udp: true } : {}),
    ...(protocol === 'https' ? { tls: true, 'skip-cert-verify': true } : {}),
    ...(dialer ? { 'dialer-proxy': dialer } : {}),
  }
}

/** 开关组：第一个是重新载入配置后默认选的，所以要按现在的开关排 */
const gate = (name: string, target: string, on: boolean): Json => ({
  name,
  type: 'select',
  proxies: on ? [target, REJECT] : [REJECT, target],
  'empty-fallback': REJECT,
})

/** 程序实际走哪个代理：没单独指定的走统一出口；指的代理已经删掉时没有出路 */
export function proxyOf(config: AppProxyConfig, via: string) {
  const id = via || config.exit
  return config.proxies.find((p) => p.id === id)
}

export const kernelBase = (controller: KernelInput['controller']): Json => ({
  mode: 'rule',
  'log-level': 'info',
  ipv6: true,
  'allow-lan': false,
  'find-process-mode': 'off',
  'geo-auto-update': false,
  'unified-delay': true,
  'external-controller': `127.0.0.1:${controller.port}`,
  secret: controller.secret,
  // 选中的节点由面板记，内核重启后按配置来
  profile: { 'store-selected': false, 'store-fake-ip': false },
  // 国内的系统域名查询可能拿到假的 IP：从连接内容里认出域名，交给代理那头去查
  sniffer: {
    enable: true,
    'override-destination': true,
    'parse-pure-ip': true,
    'force-dns-mapping': true,
    sniff: {
      TLS: { ports: ['1-65535'] },
      HTTP: { ports: ['1-65535'], 'override-destination': true },
      QUIC: { ports: ['443', '8443'] },
    },
  },
  rules: [`MATCH,${REJECT}`],
})

/** 节点文件：测延迟由上面的组来做，这里不重复测。机场常常不写 udp，不写内核就不转：一律打开，转不转得了由检测说了算 */
export const subProvider = (file: string): Json => ({
  type: 'file',
  path: file,
  'health-check': { enable: false, url: TEST_URL, interval: 0 },
  override: { udp: true },
})

export function buildKernelConfig(i: KernelInput): Json {
  const { config } = i
  const subs = config.proxies.filter((p) => p.kind === 'sub')
  const statics = config.proxies.filter((p) => p.kind === 'static')
  const known = (id: string) => subs.some((s) => s.id === id)
  const groups: Json[] = []
  for (const s of subs) {
    groups.push(subGroup(s, i.nodes[s.id] ?? [], i.testUrl ?? TEST_URL))
    groups.push({ name: allNodes(s.id), type: 'select', use: [s.id], 'empty-fallback': REJECT })
  }
  for (const p of config.proxies) groups.push(gate(gateGroup(p.id), realProxy(p.id), p.enabled))
  for (const a of config.programs) {
    const p = proxyOf(config, a.via)
    if (!p) groups.push({ name: programGroup(a.id), type: 'select', proxies: [REJECT], 'empty-fallback': REJECT })
    else groups.push(gate(programGroup(a.id), gateGroup(p.id), config.on && a.enabled))
  }
  return {
    ...kernelBase(i.controller),
    listeners: [
      ...config.programs.map((a) => ({
        name: programGroup(a.id),
        type: 'socks',
        listen: '127.0.0.1',
        port: a.port,
        // 一直开着：哪些程序的 UDP 送过来由接管组件那边定，这里跟着改会断掉正连着的
        udp: true,
        proxy: programGroup(a.id),
      })),
      ...config.proxies
        .filter((p) => i.checkPorts[p.id])
        .map((p) => ({
          name: checkListener(p.id),
          type: 'mixed',
          listen: '127.0.0.1',
          port: i.checkPorts[p.id],
          udp: true,
          proxy: realProxy(p.id),
        })),
    ],
    proxies: statics.map((p) =>
      staticOutbound(
        realProxy(p.id),
        p,
        p.protocol,
        i.passwords[p.id] ?? '',
        // 先经过的订阅删掉了：指到 REJECT，不能悄悄变成直接连
        p.through ? (known(p.through) ? gateGroup(p.through) : REJECT) : '',
      ),
    ),
    'proxy-providers': Object.fromEntries(subs.map((s) => [s.id, subProvider(i.subFile(s.id))])),
    'proxy-groups': groups,
  }
}
