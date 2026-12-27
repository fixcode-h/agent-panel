/**
 * 小工具「程序走代理」的数据结构（ADR 0111）。
 *
 * 配置存数据目录 app-proxy/config.json；订阅地址、静态 IP 的密码、内核控制口令不在这里，
 * 加密存 server/secrets（命名空间 tool:app-proxy），网页只拿到「设没设」。
 */
import { z } from 'zod'
import { stepJobOf } from '../step-job.ts'

const Port = z.number().int().min(1).max(65535)
const Id = z.string().regex(/^[a-z0-9]{1,16}$/)

/** 名单里的一个程序。关掉开关 = 不能联网；从名单移除才恢复直接上网 */
export const AppProxyProgram = z.object({
  id: Id,
  name: z.string().trim().min(1).max(80),
  /** 可执行文件的完整路径：接管按它认程序，不按文件名认（面板自己也是 node.exe） */
  exe: z.string().trim().min(1).max(1000),
  /** 面板里的 Agent 是哪一个（shared/clis 的 id）；别的程序是空串 */
  cli: z.string().max(40).default(''),
  enabled: z.boolean().default(true),
  /** 它启动的程序（git、node、npm…）也走同一条线路 */
  children: z.boolean().default(true),
  /** UDP 也从代理出去；没设就是不开（原因见 udp.ts 的 wantsUdp） */
  udp: z.boolean().optional(),
  /** 从哪个代理出去：空串 = 统一出口，否则是代理的 id */
  via: z.string().max(16).default(''),
  /** 内核给它单独开的本机端口 */
  port: Port,
  addedAt: z.number().default(0),
})
export type AppProxyProgram = z.infer<typeof AppProxyProgram>

/** 机场给的用量（响应头 subscription-userinfo），字节；expire 是毫秒时间戳，0 = 没给 */
export const SubUsage = z.object({ used: z.number(), total: z.number(), expire: z.number() })
export type SubUsage = z.infer<typeof SubUsage>

/** 最近一次测到这条线路转不转 UDP；空 = 还没测过，当不转 */
const UdpSeen = z.enum(['', 'yes', 'no']).catch('').default('')

export const SubProxy = z.object({
  kind: z.literal('sub'),
  id: Id,
  name: z.string().trim().min(1).max(60),
  enabled: z.boolean().default(true),
  /** auto = 自动挑最快；pick = 固定一个 */
  mode: z.enum(['auto', 'pick']).catch('auto').default('auto'),
  /** 只在这些地区里挑（areas.ts 的地区 id）；空 = 不限 */
  areas: z.array(z.string().max(20)).max(20).default([]),
  /** 固定用哪个节点 */
  node: z.string().max(200).default(''),
  /** 固定的节点断了自动换下一个 */
  autoNext: z.boolean().default(true),
  updatedAt: z.number().default(0),
  usage: SubUsage.nullable().default(null),
  udp: UdpSeen,
})
export type SubProxy = z.infer<typeof SubProxy>

export const StaticProtocol = z.enum(['socks5', 'http', 'https'])
export type StaticProtocol = z.infer<typeof StaticProtocol>

/** 最近一次核对到的出口：网站看到的 IP 和位置 */
export const ExitInfo = z.object({
  ip: z.string(),
  country: z.string().default(''),
  city: z.string().default(''),
  at: z.number(),
})
export type ExitInfo = z.infer<typeof ExitInfo>

export const StaticProxy = z.object({
  kind: z.literal('static'),
  id: Id,
  name: z.string().trim().min(1).max(60),
  enabled: z.boolean().default(true),
  host: z.string().trim().min(1).max(255),
  port: Port,
  user: z.string().max(200).default(''),
  protocol: StaticProtocol.catch('socks5').default('socks5'),
  /** 先经过哪个订阅的节点；空 = 直接连 */
  through: z.string().max(16).default(''),
  udp: UdpSeen,
})
export type StaticProxy = z.infer<typeof StaticProxy>

export const AppProxyItem = z.discriminatedUnion('kind', [SubProxy, StaticProxy])
export type AppProxyItem = z.infer<typeof AppProxyItem>

export const AppProxyConfig = z.object({
  /** 总开关：关掉后名单里的程序都不能联网 */
  on: z.boolean().default(true),
  /** 统一出口：没单独指定的程序从这个代理出去 */
  exit: z.string().max(16).default(''),
  /** 电脑上别的代理软件的本机端口也拦：名单里的程序连它就绕开了这里指定的代理 */
  blockOthers: z.boolean().default(true),
  /** 同名、没进名单、用户点了「不用管」的程序（matchPath 换过的路径）：不再提醒 */
  ignored: z.array(z.string().max(1000)).max(200).default([]),
  proxies: z.array(AppProxyItem).max(30).default([]),
  programs: z.array(AppProxyProgram).max(100).default([]),
})
export type AppProxyConfig = z.infer<typeof AppProxyConfig>

export const AppProxyNode = z.object({
  name: z.string(),
  /** 协议名，例如 Vless、Hysteria2 */
  type: z.string(),
  area: z.string(),
  /** 最近一次测速，毫秒；null = 连不上，undefined = 还没测 */
  ms: z.number().nullable().optional(),
})
export type AppProxyNode = z.infer<typeof AppProxyNode>

/**
 * 程序的状态：on 走着代理；off 自己的开关关着；poff 它走的代理关着；alloff 总开关关着；
 * down 代理走不通；core 内核或接管组件没起来；none 没有能走的代理。除了 on 和 checking，这些都是「不能联网」。
 * bare 接管组件没装：加进名单也管不到它，它在直接上网，页面要用红字说清楚
 */
export const ProgramState = z.enum(['on', 'checking', 'off', 'poff', 'alloff', 'down', 'core', 'none', 'bare'])
export type ProgramState = z.infer<typeof ProgramState>

export const ProgramStatus = z.object({
  state: ProgramState,
  /** 进到这个状态的时间 */
  since: z.number(),
  /** 实际走的代理 id（统一出口已经换算好）；没有是空串 */
  proxy: z.string(),
  /** 不能联网时的原因，直接显示 */
  why: z.string(),
})
export type ProgramStatus = z.infer<typeof ProgramStatus>

/**
 * 名单里的程序文件本身的情况。missing：文件不在了（卸载、换了安装位置），名单里这一条已经管不到它；
 * strays：和它同名、正在运行、却不归名单管的（终端里另装的一份 claude.exe），它们在直接上网
 */
export const ProgramFile = z.object({
  missing: z.boolean(),
  strays: z.array(z.object({ exe: z.string(), name: z.string() })),
})
export type ProgramFile = z.infer<typeof ProgramFile>

/** 每次检测一格：ms 为 null 是没通 */
export const ProxyCheck = z.object({ at: z.number(), ms: z.number().nullable() })
export type ProxyCheck = z.infer<typeof ProxyCheck>

export const ProxyStatus = z.object({
  state: z.enum(['ok', 'down', 'off', 'checking']),
  since: z.number(),
  ms: z.number().nullable(),
  why: z.string(),
  /** 哪一段断了：node 订阅节点，static 静态 IP，空 = 没断 */
  broken: z.enum(['', 'node', 'static']),
  /** 现在用的订阅节点（静态 IP 是它先经过的那个） */
  node: z.string(),
  nodeMs: z.number().nullable(),
  exit: ExitInfo.nullable(),
  /** 最近一小时的检测，旧的在前 */
  checks: z.array(ProxyCheck),
  /** 今天断过几次、一共多久（毫秒） */
  downToday: z.object({ times: z.number(), ms: z.number() }),
})
export type ProxyStatus = z.infer<typeof ProxyStatus>

export const AppProxyEvent = z.object({
  at: z.number(),
  tone: z.enum(['ok', 'err', 'idle']),
  text: z.string(),
  /** 和哪些程序、代理有关：详情页只列自己的 */
  of: z.array(z.string()),
})
export type AppProxyEvent = z.infer<typeof AppProxyEvent>

export const AppProxyJob = stepJobOf(['install', 'uninstall'])
export type AppProxyJob = z.infer<typeof AppProxyJob>

/** 接管组件：把名单里的程序的连接转进内核 */
export const CaptureStatus = z.object({
  /** 这个系统有没有能用的接管组件（一期只有 Windows） */
  supported: z.boolean(),
  engine: z.string(),
  version: z.string(),
  state: z.enum(['missing', 'stopped', 'starting', 'running', 'error']),
  detail: z.string().default(''),
  /** 防火墙兜底：接管组件停着时由系统拦住名单里的程序 */
  guard: z.enum(['missing', 'on', 'error']),
  /** 装的是带内核服务的那一版：面板关着也走代理、UDP 也能转。旧版要重新安装一次才有 */
  full: z.boolean(),
})
export type CaptureStatus = z.infer<typeof CaptureStatus>

export const AppProxyOverview = z.object({
  config: AppProxyConfig,
  /** 配置文件坏了、已经挪去备份：给用户看的一句话；没坏是空串 */
  configNotice: z.string(),
  capture: CaptureStatus,
  kernel: z.object({
    name: z.string(),
    version: z.string(),
    ready: z.boolean(),
    state: z.enum(['off', 'starting', 'running', 'error']),
    error: z.string(),
  }),
  programs: z.record(z.string(), ProgramStatus),
  /** 程序文件有问题的才有 */
  files: z.record(z.string(), ProgramFile),
  proxies: z.record(z.string(), ProxyStatus),
  /** 每个订阅的节点 */
  nodes: z.record(z.string(), z.array(AppProxyNode)),
  /** 新的在前 */
  events: z.array(AppProxyEvent),
  job: AppProxyJob.nullable(),
  /** 电脑上开着的别的代理（系统代理、常见代理软件的端口），host:port；页面上说明名单里的程序连它会怎样 */
  localProxies: z.array(z.string()),
  /** 其中 Windows 的系统代理、环境变量指着的：没单独设过代理的程序会照着去连，那样就到不了这里 */
  pointed: z.array(z.string()),
  /** 正在做的慢事：测速、更新订阅、重新检测，值是代理 id */
  busy: z.array(z.string()),
})
export type AppProxyOverview = z.infer<typeof AppProxyOverview>

/** 正在连的一条 */
export const LiveConn = z.object({
  id: z.string(),
  program: z.string(),
  host: z.string(),
  /** 每秒字节数，上下行合计 */
  rate: z.number(),
  total: z.number(),
  since: z.number(),
})
export type LiveConn = z.infer<typeof LiveConn>

/** 断开的、被拦下的：同一个程序同一个网站合成一条 */
export const PastConn = z.object({
  program: z.string(),
  host: z.string(),
  times: z.number(),
  total: z.number(),
  why: z.string(),
  at: z.number(),
})
export type PastConn = z.infer<typeof PastConn>

/** 连接表：只推给打开着这个页面的浏览器，一秒一次 */
export const AppProxyLive = z.object({
  conns: z.array(LiveConn),
  closed: z.array(PastConn),
  blocked: z.array(PastConn),
})
export type AppProxyLive = z.infer<typeof AppProxyLive>

/** 「添加程序」里的一项 */
export const AppCandidate = z.object({
  name: z.string(),
  /** 空串 = 找到了这个 Agent 但没法单独接管（why 写原因）或者没装 */
  exe: z.string(),
  cli: z.string().default(''),
  publisher: z.string().default(''),
  /** 图标，data:image/png;base64,…；没有是空串 */
  icon: z.string().default(''),
  /** 不能加的原因 */
  why: z.string().default(''),
})
export type AppCandidate = z.infer<typeof AppCandidate>

export const AppCandidates = z.object({
  agents: z.array(AppCandidate),
  installed: z.array(AppCandidate),
  running: z.array(AppCandidate),
  /** 没列全时的说明 */
  note: z.string(),
})
export type AppCandidates = z.infer<typeof AppCandidates>

export const AddPrograms = z.object({
  items: z
    .array(
      z.object({ name: z.string().trim().min(1).max(80), exe: z.string().trim().min(1).max(1000), cli: z.string() }),
    )
    .min(1)
    .max(50),
  via: z.string().max(16).default(''),
})
export type AddPrograms = z.infer<typeof AddPrograms>

export const PatchAppProxy = z.object({
  on: z.boolean().optional(),
  exit: z.string().max(16).optional(),
  blockOthers: z.boolean().optional(),
})
export type PatchAppProxy = z.infer<typeof PatchAppProxy>

export const PatchProgram = z.object({
  enabled: z.boolean().optional(),
  children: z.boolean().optional(),
  udp: z.boolean().optional(),
  via: z.string().max(16).optional(),
  name: z.string().trim().min(1).max(80).optional(),
  /** 换成另一个程序文件：重装到别处、加错了 */
  exe: z.string().trim().min(1).max(1000).optional(),
})
export type PatchProgram = z.infer<typeof PatchProgram>

/** 加订阅：url 只收不回 */
export const AddSub = z.object({ url: z.string().trim().min(1).max(4000), name: z.string().trim().max(60).default('') })
export type AddSub = z.infer<typeof AddSub>

/** 加静态 IP、检测静态 IP：密码只收不回；protocol 空 = 自动认 */
export const StaticDraft = z.object({
  name: z.string().trim().max(60).default(''),
  host: z.string().trim().min(1).max(255),
  port: Port,
  user: z.string().max(200).default(''),
  password: z.string().max(500).default(''),
  protocol: StaticProtocol.or(z.literal('')).default(''),
  through: z.string().max(16).default(''),
  /** 设成统一出口 */
  exit: z.boolean().default(true),
  /** 只让这几个程序走它（程序 id） */
  programs: z.array(Id).max(100).default([]),
})
export type StaticDraft = z.infer<typeof StaticDraft>

export const PatchProxy = z.object({
  enabled: z.boolean().optional(),
  name: z.string().trim().min(1).max(60).optional(),
  mode: z.enum(['auto', 'pick']).optional(),
  areas: z.array(z.string().max(20)).max(20).optional(),
  node: z.string().max(200).optional(),
  autoNext: z.boolean().optional(),
  through: z.string().max(16).optional(),
  host: z.string().trim().min(1).max(255).optional(),
  port: Port.optional(),
  user: z.string().max(200).optional(),
  password: z.string().max(500).optional(),
  protocol: StaticProtocol.optional(),
  url: z.string().trim().max(4000).optional(),
})
export type PatchProxy = z.infer<typeof PatchProxy>

/** 清空记录：最近断开、被拦下（按程序），最近发生的事（按程序或代理） */
export const ClearRecords = z.object({ id: Id, what: z.enum(['closed', 'blocked', 'events']) })
export type ClearRecords = z.infer<typeof ClearRecords>

/** 检测静态 IP 的一步 */
export const ProbeStep = z.object({
  id: z.enum(['node', 'login', 'exit']),
  state: z.enum(['ok', 'err', 'skip']),
  note: z.string(),
})
export const ProbeResult = z.object({
  ok: z.boolean(),
  protocol: StaticProtocol.or(z.literal('')),
  exit: ExitInfo.nullable(),
  ms: z.number().nullable(),
  steps: z.array(ProbeStep),
})
export type ProbeResult = z.infer<typeof ProbeResult>
