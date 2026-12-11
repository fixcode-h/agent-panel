/**
 * 演示：小工具「远程桌面（frp）」。演示版没有本机进程、SSH 和出网：配置校验、frps 对比、安全组规则照样用
 * shared/tools/frp 里的同一份逻辑；部署、同步、测试马上给出「做完了」的结果，看得到每一步长什么样。
 * 服务器地址用文档专用网段 203.0.113.0/24，不指向真实机器。
 */
import {
  FRP_VERSION,
  defaultMappings,
  frpAsset,
  frpsConfig,
  frpsDiff,
  rdpMapping,
  securityRules,
} from '@shared/tools/frp/config'
import {
  FrpConfig,
  FrpConfigSave,
  type AliyunServer,
  type FrpJob,
  type FrpOverview,
  type FrpStep,
  type FrpsStatus,
} from '@shared/tools/frp/schema'
import { fail } from './demo-http'
import { demoIntegrationAuthed, demoIntegrationInstalled } from './demo-integrations'

const HOST = '203.0.113.24'
const TOKEN = 'demo-token-7f3a'
/** 演示用的主机指纹：占位，不是任何真实服务器的 */
const DEMO_FP = 'SHA256:xxxx-demo-host-fingerprint-xxxx'

// 演示的状态只在这一页里
const st = {
  config: FrpConfig.parse({
    host: HOST,
    hostKey: DEMO_FP,
    mappings: defaultMappings(33890),
    aliyun: {
      accessKeyId: 'LTAI5tDemoKeyId',
      regionId: 'cn-hangzhou',
      instanceId: 'i-bp1demo0instance',
      securityGroupId: 'sg-bp1demo0group',
    },
    deployed: { version: FRP_VERSION, arch: 'x86_64', os: 'Ubuntu 22.04', at: Date.now() - 3_600_000 },
  }),
  /** 服务器上「现在」的配置：同步前对比用 */
  server: null as FrpConfig | null,
  password: true,
  panelKey: false,
  aliyunTail: '',
  token: TOKEN,
  frpc: 'running' as FrpOverview['frpc']['state'],
  since: Date.now() - 1_800_000,
  job: null as FrpJob | null,
  /** 服务器上 frps 的运行状态（演示）：查过之前页面上没有 */
  frpsActive: 'active',
  frps: null as FrpsStatus | null,
}
st.server = st.config

/** 演示里查服务器上的 frps：装着、跑着、连接端口在听，日志是 frps 的样子 */
function frpsNow(): FrpsStatus {
  const on = st.frpsActive === 'active'
  const v: FrpsStatus = {
    checkedAt: Date.now(),
    error: '',
    installed: true,
    version: st.config.deployed.version || FRP_VERSION,
    active: st.frpsActive,
    enabled: true,
    since: on ? 'Fri 2026-12-11 09:12:40 CST' : '',
    memory: on ? 18_350_080 : 0,
    listening: on,
    os: st.config.deployed.os || 'Ubuntu 22.04',
    arch: st.config.deployed.arch || 'x86_64',
    log: on
      ? [
          '2026-12-11T09:12:40+0800 demo systemd[1]: Started Agent Panel frps.',
          `2026-12-11T09:12:40+0800 demo agent-panel-frps[812]: [I] [frps/root.go:105] frps uses config file: /etc/agent-panel-frp/frps.toml`,
          `2026-12-11T09:12:40+0800 demo agent-panel-frps[812]: [I] [server/service.go:237] frps tcp listen on 0.0.0.0:${st.config.bindPort}`,
          '2026-12-11T09:13:02+0800 demo agent-panel-frps[812]: [I] [server/control.go:399] [a1b2c3d4] client login info: ip [198.51.100.20:51234] version [0.72.0]',
          `2026-12-11T09:13:02+0800 demo agent-panel-frps[812]: [I] [proxy/tcp.go:82] [a1b2c3d4] [agent-panel-m-rdp] tcp proxy listen port [${st.config.portStart}]`,
        ]
      : ['2026-12-11T09:20:11+0800 demo systemd[1]: Stopped Agent Panel frps.'],
  }
  st.frps = v
  return v
}

const log = () => [
  `[I] [client/service.go:295] login to server success, get run id [a1b2c3d4]`,
  ...st.config.mappings
    .filter((m) => m.enabled)
    .map((m) => `[I] [proxy/proxy_manager.go:173] [agent-panel-m-${m.id}] start proxy success`),
]

function overview(): FrpOverview {
  const c = frpAsset('windows', 'x64')!
  const s = frpAsset('linux', st.config.deployed.arch || 'x86_64')!
  const on = st.frpc === 'running'
  return {
    config: st.config,
    secrets: {
      password: st.password,
      panelKey: st.panelKey,
      tokenTail: st.token.slice(-4),
      aliyunSecretTail: st.aliyunTail,
    },
    version: FRP_VERSION,
    packages: [
      {
        name: 'frpc',
        platform: c.platform,
        version: FRP_VERSION,
        ready: true,
        path: `C:\\Users\\demo\\.agent-panel\\frp\\bin\\${FRP_VERSION}\\frpc.exe`,
      },
      {
        name: 'frps',
        platform: s.platform,
        version: FRP_VERSION,
        ready: true,
        path: `C:\\Users\\demo\\.agent-panel\\frp\\bin\\${FRP_VERSION}\\${s.platform}\\frps`,
      },
    ],
    binDir: `C:\\Users\\demo\\.agent-panel\\frp\\bin\\${FRP_VERSION}`,
    frpc: { state: st.frpc, error: '', since: on ? st.since : undefined, log: on ? log() : [] },
    mappingStates: on
      ? Object.fromEntries(st.config.mappings.filter((m) => m.enabled).map((m) => [m.id, { ok: true, error: '' }]))
      : {},
    job: st.job,
    windows: true,
    frps: st.frps,
    aliyunCli: {
      installed: demoIntegrationInstalled('aliyun'),
      authed: demoIntegrationAuthed('aliyun'),
      account: demoIntegrationAuthed('aliyun') ? '1234567890123456:user/demo' : '',
    },
  }
}

/** 演示账号下的服务器：地址都在文档专用网段 */
const SERVERS: AliyunServer[] = [
  { kind: 'ecs', id: 'i-bp1demo0instance', name: '开发机', ip: HOST, regionId: 'cn-hangzhou', status: 'Running' },
  {
    kind: 'ecs',
    id: 'i-uf6demo1instance',
    name: '测试服',
    ip: '203.0.113.57',
    regionId: 'cn-shanghai',
    status: 'Stopped',
  },
  {
    kind: 'swas',
    id: 'demo2swas0instance',
    name: '轻量-家里',
    ip: '198.51.100.8',
    regionId: 'cn-shenzhen',
    status: 'Running',
  },
]
const demoReady = () => demoIntegrationAuthed('aliyun') || (!!st.aliyunTail && !!st.config.aliyun.accessKeyId)

const ok = (id: string, title: string, detail = ''): FrpStep => ({ id, title, state: 'ok', detail })

function finishJob(kind: FrpJob['kind'], steps: FrpStep[]) {
  st.job = { kind, steps, running: false, error: '', startedAt: Date.now() - 4000, endedAt: Date.now() }
  st.server = st.config
  st.config = { ...st.config, deployed: { version: FRP_VERSION, arch: 'x86_64', os: 'Ubuntu 22.04', at: Date.now() } }
  // 部署只管服务器，本机 frpc 不替用户启动；同步时在跑的按新参数重连
}

const sshSteps = (kind: 'deploy' | 'sync') => [
  ok('connect', '登录服务器', `${st.config.sshUser}@${st.config.host}`),
  ok('download', `本机准备 frps ${FRP_VERSION}`, '已下载'),
  ok(
    'upload',
    '上传到服务器',
    kind === 'sync' && st.server?.deployed.version === FRP_VERSION ? `服务器上已经是 ${FRP_VERSION}` : '',
  ),
  ok('install', '装成系统服务、写配置、放行系统防火墙'),
  st.config.auth === 'panelKey'
    ? ok('key', '装面板密钥')
    : { id: 'key', title: '装面板密钥', state: 'skip' as const, detail: '没选面板密钥' },
  st.config.provider === 'aliyun' && demoReady()
    ? ok('aliyun', '阿里云安全组放行', '规则已经都在')
    : {
        id: 'aliyun',
        title: '阿里云安全组放行',
        state: 'skip' as const,
        detail: st.config.provider === 'aliyun' ? '没填 AccessKey、也没在账号授权里登录阿里云：请在控制台手动放行' : '',
      },
  ...(kind === 'sync'
    ? [
        st.frpc === 'running'
          ? ok('frpc', '按新参数重连本机 frpc', '已连上')
          : {
              id: 'frpc',
              title: '按新参数重连本机 frpc',
              state: 'skip' as const,
              detail: '本机 frpc 没在运行，点「远程桌面」里的按钮再启动',
            },
      ]
    : []),
]

export function demoFrp(method: string, rest: string[], body: unknown) {
  const path = rest.join('/')
  if (method === 'GET' && !path) return overview()
  if (method === 'GET' && path === 'rdp')
    return {
      supported: true,
      port: 3389,
      items: [
        { id: 'edition', ok: true, title: 'Windows 11 专业版', detail: '支持被远程桌面连接' },
        { id: 'enabled', ok: true, title: '远程桌面已开启', detail: '端口 3389' },
        { id: 'listen', ok: true, title: '本机 3389 端口在听', detail: '' },
        { id: 'nla', ok: true, title: '网络级身份验证（NLA）已开', detail: '没登录前不给出桌面画面' },
        {
          id: 'lockout',
          ok: false,
          warn: true,
          title: '没开「账户锁定」：公网端口会被扫描、反复试密码',
          detail: '建议：安全组只放行常用的访问 IP；或用管理员运行 net accounts /lockoutthreshold:10',
        },
        {
          id: 'password',
          ok: null,
          title: '登录账号要设密码',
          detail: '空密码的账号 Windows 默认不许远程登录；用这台电脑的 Windows 账号和密码连',
        },
      ],
    }
  if (method === 'PUT' && path === 'config') {
    const p = FrpConfigSave.safeParse(body)
    if (!p.success) return fail('配置格式不对')
    const c = p.data.config
    if (p.data.clearPassword || c.auth !== 'savedPassword') st.password = false
    else if (p.data.password) st.password = true
    if (p.data.clearAliyunSecret) st.aliyunTail = ''
    else if (p.data.aliyunSecret?.trim()) st.aliyunTail = p.data.aliyunSecret.trim().slice(-4)
    const moved = c.host !== st.config.host || c.sshPort !== st.config.sshPort
    const picked = c.aliyun.instanceId !== st.config.aliyun.instanceId
    st.config = moved
      ? {
          ...c,
          hostKey: '',
          deployed: {},
          aliyun: picked ? c.aliyun : { ...c.aliyun, regionId: '', instanceId: '', securityGroupId: '', kind: '' },
        }
      : { ...c, hostKey: st.config.hostKey, deployed: st.config.deployed }
    if (moved) {
      st.frpc = 'off'
      st.frps = null
    }
    return overview()
  }
  if (method !== 'POST') return fail('演示里没有这个操作', 404)
  switch (path) {
    case 'test-login':
      if (!st.config.hostKey) st.config = { ...st.config, hostKey: DEMO_FP }
      return {
        os: 'Ubuntu 22.04',
        arch: 'x86_64',
        systemd: true,
        root: st.config.sshUser === 'root',
        frps: st.config.deployed.version ?? '',
        fingerprint: st.config.hostKey,
        newHostKey: false,
      }
    case 'deploy':
      if (st.config.auth === 'panelKey') st.panelKey = true
      finishJob('deploy', sshSteps('deploy'))
      st.frpsActive = 'active'
      frpsNow()
      return overview()
    case 'frps/status':
      if (!st.config.deployed.version) {
        st.frps = { ...frpsNow(), installed: false, version: '', active: '', listening: false, log: [] }
        return st.frps
      }
      return frpsNow()
    case 'frps/action': {
      const a = (body as { action?: string } | null)?.action
      st.frpsActive = a === 'stop' ? 'inactive' : 'active'
      return frpsNow()
    }
    case 'sync':
      finishJob('sync', sshSteps('sync'))
      return overview()
    case 'sync/preview': {
      const s = st.server ?? st.config
      return frpsDiff(st.config, st.token, { text: frpsConfig(s, TOKEN), version: s.deployed.version ?? '' })
    }
    case 'start':
      st.frpc = 'running'
      st.since = Date.now()
      return overview()
    case 'stop':
      st.frpc = 'off'
      return overview()
    case 'conn-test': {
      const rdp = rdpMapping(st.config)
      return {
        steps: [
          ok('config', '配置'),
          ok('local', '本机远程桌面在听', '127.0.0.1:3389'),
          ok('ssh', 'SSH 登录服务器，frps 在运行', 'frps 在运行'),
          ok('bind', `从本机连服务器 frpc 端口 ${st.config.bindPort}`, '38 毫秒'),
          st.frpc === 'running'
            ? ok('frpc', '本机 frpc 登录 frps', '已连上')
            : { id: 'frpc', title: '本机 frpc 登录 frps', state: 'fail' as const, detail: 'frpc 没在运行：点「启动」' },
          st.frpc === 'running'
            ? ok('public', `经公网端口 ${rdp?.remotePort ?? ''} 打到本机远程桌面`, '41 毫秒，远程桌面有回应')
            : {
                id: 'public',
                title: `经公网端口 ${rdp?.remotePort ?? ''} 打到本机远程桌面`,
                state: 'skip' as const,
                detail: '',
              },
        ],
      }
    }
    case 'token':
      st.token = `demo-token-${Math.random().toString(16).slice(2, 6)}`
      return overview()
    case 'forget-host-key':
      st.config = { ...st.config, hostKey: '' }
      return overview()
    case 'revoke-key':
      st.panelKey = false
      st.config = { ...st.config, auth: 'askEveryTime' }
      return overview()
    case 'aliyun': {
      if (!demoReady()) return fail('阿里云 CLI 没有登录：去「设置 · 账号授权」登录阿里云，或在小工具里填 AccessKey')
      const hit = SERVERS.find((x) => x.ip === st.config.host)
      if (!hit) return fail(`这个阿里云账号下找不到公网 IP 是 ${st.config.host} 的云服务器或轻量服务器`)
      const n = securityRules(st.config).length
      const sg = hit.kind === 'ecs' ? 'sg-bp1demo0group' : ''
      st.config = {
        ...st.config,
        aliyun: {
          ...st.config.aliyun,
          regionId: hit.regionId,
          instanceId: hit.id,
          securityGroupId: sg,
          kind: hit.kind,
        },
      }
      return {
        kind: hit.kind,
        regionId: hit.regionId,
        instanceId: hit.id,
        securityGroupId: sg,
        added: [],
        existed: Array.from({ length: n }, (_, i) => `规则 ${i + 1}`),
      }
    }
    case 'aliyun/servers':
      if (!demoReady()) return fail('阿里云 CLI 没有登录：去「设置 · 账号授权」登录阿里云，或在小工具里填 AccessKey')
      return {
        items: SERVERS,
        via: st.aliyunTail && st.config.aliyun.accessKeyId ? 'accessKey' : 'cli',
        notes: [
          '轻量应用服务器的接口每分钟只能调 10 次，只查了 cn-hangzhou、cn-shanghai、cn-beijing、cn-shenzhen、cn-hongkong、cn-qingdao、cn-zhangjiakou、cn-chengdu；在别的地域的请直接填 IP',
        ],
      }
    case 'download':
      st.job = {
        kind: 'download',
        steps: [ok('frpc', 'frpc（本机）', '已下载'), ok('frps', 'frps（服务器）', '已下载')],
        running: false,
        error: '',
        startedAt: Date.now(),
        endedAt: Date.now(),
      }
      return overview()
    case 'job/clear':
      st.job = null
      return overview()
  }
  return fail('演示里没有这个操作', 404)
}
