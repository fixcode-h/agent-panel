import {
  INTEGRATIONS,
  getIntegration,
  type IntegrationInstallJob,
  type IntegrationLoginJob,
  type IntegrationView,
} from '@shared/integrations'

/**
 * 在线演示里的授权：不碰本机的 gh、cloudflared，模拟一次浏览器授权过程。
 * 页面上的流程和真实环境一样（检测、授权中、授权码、完成、退出）。
 */
const authed = new Set<string>()
const jobs = new Map<string, IntegrationLoginJob>()
const timers = new Map<string, ReturnType<typeof setTimeout>>()
/** 演示一开始没装的工具：阿里云 CLI 用来演示「没有 winget 时面板自己下载」的一键安装 */
const missing = new Set(['aliyun'])
const installs = new Map<string, IntegrationInstallJob>()

/** 一键安装：没有 winget，面板自己下载（进度一点点涨），装完算已安装 */
function startInstall(id: string): IntegrationInstallJob {
  const def = getIntegration(id)
  const job: IntegrationInstallJob = {
    integration: id,
    status: 'running',
    method: `下载 ${def?.command ?? id} ${def?.download?.version ?? ''}（核对 SHA256）`,
    output: '> 下载到数据目录\n从 aliyuncli.alicdn.com 下载\n',
    percent: -1,
    startedAt: Date.now(),
  }
  installs.set(id, job)
  let n = 0
  const timer = setInterval(() => {
    n += 20
    job.percent = Math.min(100, n)
    if (n < 120) return
    clearInterval(timer)
    job.status = 'done'
    job.percent = undefined
    missing.delete(id)
  }, 500)
  return { ...job }
}

const VERSION: Record<string, string> = {
  github: 'gh version 2.97.0（演示）',
  cloudflared: 'cloudflared version 2026.1.0（演示）',
  vercel: 'Vercel CLI 65.2.0（演示）',
  feishu: 'lark-cli version 1.0.100（演示）',
  aliyun: '3.6.3（演示）',
}

/** 演示里授权后显示的账号：和真实后端的 account 一样，认不出时留空 */
const ACCOUNT: Record<string, string> = {
  github: 'demo-user',
  vercel: 'demo-vercel',
  feishu: '演示用户',
  aliyun: '1234567890123456:user/demo',
}

/** 演示里这个工具授权了没有：别的演示后端（远程桌面列阿里云服务器）按它决定 */
export const demoIntegrationAuthed = (id: string) => authed.has(id)
/** 演示里这个工具装了没有 */
export const demoIntegrationInstalled = (id: string) => !missing.has(id)

/** 演示里的备用登录信息：只在内存里，和真实后端一样只回末 4 位 */
const creds = new Map<string, Record<string, string>>()
const credHints = (id: string) => {
  const def = getIntegration(id)
  const cur = creds.get(id) ?? {}
  const out: Record<string, { tail: string; value?: string }> = {}
  for (const f of def?.credentials ?? []) {
    const v = cur[f.key]
    if (v) out[f.key] = f.secret ? { tail: v.length > 8 ? v.slice(-4) : '' } : { tail: '', value: v }
  }
  return out
}

const view = (id: string): IntegrationView => {
  const def = getIntegration(id) ?? INTEGRATIONS[0]
  const on = authed.has(def.id)
  return {
    id: def.id,
    name: def.name,
    description: def.description,
    command: def.command,
    docsUrl: def.docsUrl ?? '',
    installHint: Object.values(def.install)[0] ?? '',
    canInstall: !!def.setup,
    installed: !missing.has(def.id),
    version: missing.has(def.id) ? '' : (VERSION[def.id] ?? '演示'),
    authed: on,
    account: on ? (ACCOUNT[def.id] ?? '') : '',
    browserAuth: def.auth.login.length > 0,
    tokenAuth: !!def.auth.token,
    tokenFields: def.auth.tokenFields ?? [],
    canLogout: !!def.auth.logout?.length || !!def.auth.logoutFile,
    hint: on ? '' : (def.auth.hint ?? ''),
    detail: on ? '' : '演示：还没有授权',
    credentials: def.credentials ?? [],
    credentialsNote: def.credentialsNote ?? '',
  }
}

const loginView = (id: string) => jobs.get(id) ?? null

function start(id: string): IntegrationLoginJob {
  const running = jobs.get(id)
  if (running?.status === 'running') return { ...running }
  clearTimeout(timers.get(id))
  const def = getIntegration(id) ?? INTEGRATIONS[0]
  // cloudflared 没有一次性授权码：浏览器里选完域名就写完证书
  const cloudflare = def.id === 'cloudflared'
  // vercel 的 device code flow：打印一条带 user_code 的授权链接，在链接里输码
  const vercel = def.id === 'vercel'
  // lark-cli auth login：不在终端里时把授权网址打到 stderr，没有单独的授权码
  const feishu = def.id === 'feishu'
  // aliyun configure --mode OAuth：打开阿里云登录页，回调到本机
  const ali = def.id === 'aliyun'
  const job: IntegrationLoginJob = {
    id: `demo-${crypto.randomUUID()}`,
    integration: def.id,
    status: 'running',
    url: ali
      ? 'https://signin.aliyun.com/oauth2/v1/auth?client_id=demo'
      : feishu
        ? 'https://accounts.feishu.cn/oauth/v1/device/verify?user_code=DEMO-CODE'
        : cloudflare
          ? 'https://dash.cloudflare.com/argotunnel'
          : vercel
            ? 'https://vercel.com/oauth/device?user_code=ABCD-1234'
            : 'https://github.com/login/device',
    code: cloudflare || feishu || ali ? '' : 'ABCD-1234',
    output: ali
      ? '现在您可以在浏览器中使用OAuth配置登录您的账户。\nhttps://signin.aliyun.com/oauth2/v1/auth?client_id=demo'
      : feishu
        ? 'Open the following URL in your browser to authorize:\n  https://accounts.feishu.cn/oauth/v1/device/verify?user_code=DEMO-CODE'
        : cloudflare
          ? 'A browser window should have opened at the following URL. If it failed to open, visit it manually.'
          : vercel
            ? 'Visit https://vercel.com/oauth/device?user_code=ABCD-1234'
            : '! First copy your one-time code: ABCD-1234\nPress Enter to open github.com in your browser…',
    startedAt: Date.now(),
  }
  jobs.set(id, job)
  // 不跟着 demoMs 缩短：界面检查要截「授权中」这一刻（显示授权码）
  timers.set(
    id,
    setTimeout(() => {
      if (jobs.get(id) !== job || job.status !== 'running') return
      job.status = 'done'
      authed.add(def.id)
    }, 2500),
  )
  return { ...job }
}

export function demoIntegrations(method: string, seg: string[], body: any): unknown {
  const id = seg[1] ?? 'github'
  const [action, sub] = seg.slice(2)
  if (action === 'login') {
    if (sub === 'token' && method === 'POST') {
      if (!String(body?.token ?? '').trim()) throw new Error('Token 不对')
      authed.add(id)
      jobs.delete(id)
      return view(id)
    }
    if (method === 'DELETE') {
      const job = jobs.get(id)
      if (job?.status === 'running') {
        clearTimeout(timers.get(id))
        jobs.set(id, { ...job, status: 'failed', error: '已取消' })
      }
      return { ok: true }
    }
    if (method === 'POST') return start(id)
    return loginView(id)
  }
  if (action === 'credentials') {
    if (method === 'PUT') {
      const keys = new Set((getIntegration(id)?.credentials ?? []).map((f) => f.key))
      const cur = { ...creds.get(id) }
      for (const [k, v] of Object.entries((body ?? {}) as Record<string, string>)) {
        if (!keys.has(k)) continue
        if (String(v).trim()) cur[k] = String(v).trim()
        else delete cur[k]
      }
      creds.set(id, cur)
    }
    return credHints(id)
  }
  if (action === 'install') {
    if (method === 'POST') return startInstall(id)
    const job = installs.get(id)
    return job ? { ...job } : null
  }
  if (action === 'logout' && method === 'POST') {
    authed.delete(id)
    jobs.delete(id)
    return view(id)
  }
  return INTEGRATIONS.map((def) => view(def.id))
}
