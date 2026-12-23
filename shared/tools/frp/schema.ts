/**
 * 小工具「远程桌面（frp）」的数据结构（设计稿 designs/frp远程桌面小工具-设计稿.md，ADR 0102）。
 *
 * 配置存数据目录 frp/config.json；密码、私钥、frp 令牌、阿里云 AccessKey Secret 不在这里，
 * 加密存 server/secrets（命名空间 tool:frp），网页只拿到「设没设」和末 4 位。
 */
import { z } from 'zod'

const Port = z.number().int().min(1).max(65535)

/** 一条端口映射：云服务器的 remotePort → 本机（或局域网）localIP:localPort */
export const FrpMapping = z.object({
  id: z.string().regex(/^[a-z0-9]{1,16}$/),
  name: z.string().trim().max(40).default(''),
  type: z.enum(['tcp', 'udp']).catch('tcp').default('tcp'),
  localIP: z.string().trim().max(255).default('127.0.0.1'),
  localPort: Port.catch(3389).default(3389),
  remotePort: Port,
  enabled: z.boolean().default(true),
})
export type FrpMapping = z.infer<typeof FrpMapping>

/** 以后怎么登录云服务器：记住密码（默认，用户 2026-12-11 定）/ 换成面板密钥 / 每次都输 */
export const FrpAuth = z.enum(['savedPassword', 'panelKey', 'askEveryTime'])
export type FrpAuth = z.infer<typeof FrpAuth>

export const FrpProvider = z.enum(['aliyun', 'linux'])
export type FrpProvider = z.infer<typeof FrpProvider>

/** 阿里云服务器的种类：ECS 云服务器、轻量应用服务器 */
export const AliyunServerKind = z.enum(['ecs', 'swas'])
export type AliyunServerKind = z.infer<typeof AliyunServerKind>

export const FrpConfig = z.object({
  provider: FrpProvider.catch('aliyun').default('aliyun'),
  /** 云服务器公网 IP 或域名 */
  host: z.string().trim().max(255).default(''),
  sshPort: Port.catch(22).default(22),
  sshUser: z.string().trim().max(64).default('root'),
  auth: FrpAuth.catch('savedPassword').default('savedPassword'),
  /** 第一次连上时记下的主机公钥指纹（SHA256:…），之后对不上就拒绝连接 */
  hostKey: z.string().max(200).default(''),
  /** frpc 连 frps 的端口 */
  bindPort: Port.catch(7000).default(7000),
  /** frps 的 allowPorts：映射只能用这一段 */
  portStart: Port.catch(33890).default(33890),
  portEnd: Port.catch(33899).default(33899),
  /** frpc ↔ frps 强制 TLS */
  tls: z.boolean().default(true),
  /** 面板打开时自动连，默认关（用户 2026-12-11：不要默认启动 frpc）；面板退出 frpc 一律停（不做开机自启） */
  autoConnect: z.boolean().default(false),
  /** 安全组给映射端口段写的授权对象（访问方的 IP），默认不限 */
  sourceCidr: z.string().trim().max(64).default('0.0.0.0/0'),
  mappings: z.array(FrpMapping).max(20).catch([]).default([]),
  aliyun: z
    .object({
      accessKeyId: z.string().trim().max(128).default(''),
      /** 按公网 IP 找到后缓存：下次不用把各地域再翻一遍 */
      regionId: z.string().trim().max(64).default(''),
      instanceId: z.string().trim().max(64).default(''),
      securityGroupId: z.string().trim().max(64).default(''),
      /** 是哪种服务器：ECS 云服务器放行走安全组，轻量应用服务器走它自己的防火墙；空 = 还不知道（按 ECS 找） */
      kind: AliyunServerKind.or(z.literal('')).catch('').default(''),
    })
    .prefault({}),
  /** 最近一次部署 / 同步的结果：服务器上的 frps 版本、系统 */
  deployed: z.object({ version: z.string(), arch: z.string(), os: z.string(), at: z.number() }).partial().prefault({}),
})
export type FrpConfig = z.infer<typeof FrpConfig>

/** 网页保存配置：结构同 FrpConfig，另外可以带密码和阿里云 Secret（只收不回） */
export const FrpConfigSave = z.object({
  config: FrpConfig,
  /** 空串 = 不改；记住密码方式下存进加密区 */
  password: z.string().max(500).optional(),
  aliyunSecret: z.string().max(200).optional(),
  /** 清掉已保存的密码 */
  clearPassword: z.boolean().optional(),
  clearAliyunSecret: z.boolean().optional(),
})
export type FrpConfigSave = z.infer<typeof FrpConfigSave>

/** 一次要登录服务器的操作：不记密码的方式下密码跟着请求来，用完即丢 */
export const FrpSshBody = z.object({ password: z.string().max(500).optional() })
export type FrpSshBody = z.infer<typeof FrpSshBody>

export const FrpStepState = z.enum(['wait', 'run', 'ok', 'fail', 'skip'])
export type FrpStepState = z.infer<typeof FrpStepState>

export const FrpStep = z.object({
  id: z.string(),
  title: z.string(),
  state: FrpStepState,
  detail: z.string().default(''),
  /** 进度百分比，-1 = 不确定 */
  percent: z.number().optional(),
  /** 失败时给的处理办法（阿里云安全组、令牌…） */
  hint: z.string().optional(),
})
export type FrpStep = z.infer<typeof FrpStep>

/** 部署、同步、下载这类要一阵子的事：一次只跑一个，进度推给页面 */
export const FrpJob = z.object({
  kind: z.enum(['deploy', 'sync', 'download']),
  steps: z.array(FrpStep),
  running: z.boolean(),
  error: z.string().default(''),
  startedAt: z.number(),
  endedAt: z.number().optional(),
})
export type FrpJob = z.infer<typeof FrpJob>

export const FrpcState = z.enum(['off', 'starting', 'running', 'error'])
export type FrpcState = z.infer<typeof FrpcState>

/** 本机程序包：frpc（本机平台）、frps（服务器平台，部署时上传） */
export const FrpPackage = z.object({
  name: z.enum(['frpc', 'frps']),
  platform: z.string(),
  version: z.string(),
  ready: z.boolean(),
  path: z.string().default(''),
})
export type FrpPackage = z.infer<typeof FrpPackage>

/** 服务器上 frps 的情况：登录服务器查一次，页面上显示最近一次的结果（不轮询，点「刷新」再查） */
export const FrpsStatus = z.object({
  checkedAt: z.number(),
  /** 查的时候出错了（登录不上之类）：别的字段是空的 */
  error: z.string().default(''),
  /** 面板装的 frps 在不在（程序文件和版本记录都在） */
  installed: z.boolean(),
  version: z.string(),
  /** systemd 里的状态：active / inactive / failed / activating…；没装是空 */
  active: z.string(),
  /** 开机自启（systemctl is-enabled） */
  enabled: z.boolean(),
  /** 这次启动的时间（服务器本地时间的文字） */
  since: z.string(),
  /** 占用的内存，字节；拿不到是 0 */
  memory: z.number(),
  /** frpc 连接端口有没有在监听 */
  listening: z.boolean(),
  /** 服务器上 frps.toml 里和本机参数对不上的几项（bindPort / ports / token / tls），要「同步参数」；对得上或没装是空 */
  stale: z.array(z.string()).default([]),
  os: z.string(),
  arch: z.string(),
  /** 最近的服务日志（journalctl），最多 40 行 */
  log: z.array(z.string()),
})
export type FrpsStatus = z.infer<typeof FrpsStatus>
export const FrpsAction = z.enum(['restart', 'stop', 'start'])
export type FrpsAction = z.infer<typeof FrpsAction>

export const FrpOverview = z.object({
  config: FrpConfig,
  /** 配置文件坏了、已经挪去备份：给用户看的一句话；没坏是空串 */
  configNotice: z.string(),
  secrets: z.object({
    password: z.boolean(),
    panelKey: z.boolean(),
    /** 存着一把读不了的面板密钥（旧版生成时写坏的），当成没有 */
    panelKeyBad: z.boolean(),
    /** frp 令牌末 4 位；空 = 还没生成 */
    tokenTail: z.string(),
    aliyunSecretTail: z.string(),
  }),
  version: z.string(),
  packages: z.array(FrpPackage),
  binDir: z.string(),
  frpc: z.object({
    state: FrpcState,
    error: z.string(),
    since: z.number().optional(),
    /** 第一次启动正在下载 frpc 时的进度，-1 是还不知道多大；不在下载时没有 */
    percent: z.number().optional(),
    log: z.array(z.string()),
  }),
  /** 各映射在 frpc 里的状态（按 id） */
  mappingStates: z.record(z.string(), z.object({ ok: z.boolean(), error: z.string() })),
  job: FrpJob.nullable(),
  /** 当前系统能不能做远程桌面检查（只有 Windows） */
  windows: z.boolean(),
  /** 「账号授权」里的阿里云 CLI：登录了就不用在这里填 AccessKey，也能列服务器 */
  aliyunCli: z.object({ installed: z.boolean(), authed: z.boolean(), account: z.string() }),
  /** 最近一次查到的服务器 frps 情况；这次打开面板还没查过是 null */
  frps: FrpsStatus.nullable(),
})
export type FrpOverview = z.infer<typeof FrpOverview>

export const FrpLoginResult = z.object({
  os: z.string(),
  arch: z.string(),
  systemd: z.boolean(),
  root: z.boolean(),
  /** 服务器上已经装的 frps 版本；空 = 没装 */
  frps: z.string(),
  fingerprint: z.string(),
  /** 这次是第一次见到这个指纹（刚记下） */
  newHostKey: z.boolean(),
})
export type FrpLoginResult = z.infer<typeof FrpLoginResult>

/** 同步前的对比：服务器上的 frps.toml / 版本 和本机的 */
export const FrpsDiffRow = z.object({
  key: z.string(),
  label: z.string(),
  server: z.string(),
  local: z.string(),
  changed: z.boolean(),
})
export const FrpsDiff = z.object({
  rows: z.array(FrpsDiffRow),
  /** 服务器上还没装（读不到配置） */
  missing: z.boolean(),
  uploadBinary: z.boolean(),
  changed: z.boolean(),
  /** 这次要新放行的安全组规则（文字，给没填 AccessKey 的人照着点） */
  newRules: z.array(z.string()),
})
export type FrpsDiff = z.infer<typeof FrpsDiff>

export const RdpCheckItem = z.object({
  id: z.string(),
  ok: z.boolean().nullable(),
  /** 只是建议，不算失败 */
  warn: z.boolean().optional(),
  title: z.string(),
  detail: z.string().default(''),
})
export const RdpReport = z.object({
  supported: z.boolean(),
  port: z.number(),
  items: z.array(RdpCheckItem),
})
export type RdpReport = z.infer<typeof RdpReport>

export const FrpTestResult = z.object({ steps: z.array(FrpStep) })
export type FrpTestResult = z.infer<typeof FrpTestResult>

export const AliyunApplyResult = z.object({
  kind: AliyunServerKind,
  regionId: z.string(),
  instanceId: z.string(),
  securityGroupId: z.string(),
  added: z.array(z.string()),
  existed: z.array(z.string()),
})
export type AliyunApplyResult = z.infer<typeof AliyunApplyResult>

/** 账号下的一台服务器（「公网 IP」下拉里的一项） */
export const AliyunServer = z.object({
  kind: AliyunServerKind,
  id: z.string(),
  name: z.string(),
  ip: z.string(),
  regionId: z.string(),
  /** Running / Stopped …，原样显示 */
  status: z.string(),
})
export type AliyunServer = z.infer<typeof AliyunServer>

export const AliyunServerList = z.object({
  items: z.array(AliyunServer),
  /** 用的哪条路：小工具里填的 AccessKey，还是「账号授权」里的阿里云 CLI */
  via: z.enum(['accessKey', 'cli']),
  /** 没查全的说明（限流、某个地域出错），列表照样给 */
  notes: z.array(z.string()),
})
export type AliyunServerList = z.infer<typeof AliyunServerList>
