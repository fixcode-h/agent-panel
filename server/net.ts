/**
 * 访问外网（GitHub）的请求：Node 自带的 fetch 不走代理，国内访问 GitHub 常常连不上。
 * 设置里的「启用代理」打开且填了地址就用它，否则看环境变量 HTTPS_PROXY / HTTP_PROXY；
 * 直连或配置的代理连不上时，再自动找本机正在运行的代理（系统代理 → 常见端口）重试一遍。
 */
import { execFile } from 'node:child_process'
import { request as httpRequest } from 'node:http'
import { request as httpsRequest, type RequestOptions as HttpsRequestOptions } from 'node:https'
import { ProxyAgent, fetch as proxyFetch, type Dispatcher } from 'undici'
import { getSettings } from './settings.ts'
import { fetchViaSources, type SourcesDeps } from './github-sources/index.ts'
import { t } from '../shared/i18n.ts'
import {
  DEFAULT_PROXY_PORT,
  DEFAULT_PROXY_URL,
  LOCAL_PROXY_PORTS,
  MAX_LOCAL_PROXIES,
  type DetectedProxy,
} from '../shared/proxy.ts'

/** 和 fetch 一样用；timeoutMs 只限制等到响应头的时间，之后读 body 不受它影响 */
export interface NetInit extends RequestInit {
  timeoutMs?: number
  /** 每次尝试（含回退到另一条路）开始前调用：调用方可以借此重置自己的空闲计时 */
  onAttempt?: () => void
  /** 只发一次：发出去以后才断开的不换条路再发（问模型的请求对方可能已经在算了，再发一遍要多花一份钱） */
  once?: boolean
}

/**
 * 常见本地代理端口：顺序、含哪几个、默认端口在哪里定义都见 `shared/proxy.ts`。
 * 探测时全部并发跑一遍；真正拿来做请求的本地端口最多 MAX_LOCAL_PROXIES 个（见 pickLocalProxies）。
 * ⚠ 只认 http 代理：undici 的 ProxyAgent 用不了 socks5，探测也按 `CONNECT` 判活，
 * 端口是纯 socks 时会探测失败，只能靠用户在设置里填 http 入站端口。
 */
/** 每个候选项的握手超时 */
export const PROBE_TIMEOUT_MS = 1200
/** 探测到的可用代理缓存多久；没有代理时短一些，用户刚开代理软件也能很快用上 */
const FOUND_TTL = 60_000
const MISS_TTL = 30_000
const SYSTEM_TTL = 60_000
const REG_KEY = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings'

export const ENV_PROXY = ['HTTPS_PROXY', 'https_proxy', 'HTTP_PROXY', 'http_proxy']

/** 这次请求一开始走哪条路；fallback 表示失败后要不要再找本机代理 */
export type ProxyPlan =
  { kind: 'proxy'; key: string; shown: string; system?: boolean } | { kind: 'direct'; fallback: boolean }

interface Attempt {
  key: string
  shown: string
  source: 'configured' | 'local' | 'direct'
}

/** 测试时可以替换网络请求和探测结果，不用真的连代理 */
export interface NetDeps {
  direct: (url: string, init: RequestInit) => Promise<Response>
  viaProxy: (url: string, init: RequestInit, key: string) => Promise<Response>
  plan: (url: string) => Promise<ProxyPlan>
  discover: () => Promise<string[]>
  proxyFailed?: (key: string) => void
  /** 这个地址能带的令牌（GitHub API 用环境变量或已授权的 gh）；没有返回空 */
  token?: (url: string) => Promise<string | undefined>
}

/** 本机地址永远直连：面板自己、本机模型服务都不该经过代理 */
export function isLocalUrl(url: string) {
  try {
    const { hostname } = new URL(url)
    return hostname === '127.0.0.1' || hostname === 'localhost' || hostname === '[::1]' || hostname === '::1'
  } catch {
    return false
  }
}

/** 环境变量 NO_PROXY 里列出的主机（或它的子域名）不走代理；* 表示都不走 */
export function noProxy(url: string, value = process.env.NO_PROXY ?? process.env.no_proxy ?? '') {
  const host = new URL(url).hostname.toLowerCase()
  return value
    .split(',')
    .map((x) =>
      x
        .trim()
        .toLowerCase()
        .replace(/:\d+$/, '')
        .replace(/^\*?\./, ''),
    )
    .filter(Boolean)
    .some((x) => x === '*' || host === x || host.endsWith(`.${x}`))
}

/** 补上协议并只保留 http(s)：ProxyAgent 不支持 socks，填了也不能用 */
function httpProxy(value: string) {
  const raw = value.trim()
  if (!raw) return ''
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `http://${raw}`
  try {
    const u = new URL(withScheme)
    return u.protocol === 'http:' || u.protocol === 'https:' ? withScheme : ''
  } catch {
    return ''
  }
}

/** 报错里显示代理地址时去掉里面的账号密码 */
function redact(proxy: string) {
  return proxy.replace(/\/\/[^/@]*@/, '//')
}

function dedupe(list: string[]) {
  return [...new Set(list)]
}

/**
 * Windows 系统代理：ProxyServer 可能是「host:port」，也可能是
 * 「http=host:port;https=host:port;socks=...」，https 优先、其次 http。
 * enable 是注册表里的值，开的时候是 0x1。
 */
export function windowsProxy(enable: string, server: string) {
  if (!/^(0x0*1|1)$/i.test(enable.trim())) return []
  const map = new Map<string, string>()
  for (const part of server
    .split(';')
    .map((x) => x.trim())
    .filter(Boolean)) {
    const at = part.indexOf('=')
    if (at < 0) {
      map.set('http', part)
      map.set('https', part)
    } else map.set(part.slice(0, at).trim().toLowerCase(), part.slice(at + 1).trim())
  }
  return dedupe([map.get('https') ?? '', map.get('http') ?? ''].map(httpProxy).filter(Boolean))
}

/** 解析 `reg query` 的输出（ProxyEnable / ProxyServer 两行） */
export function parseWindowsProxy(text: string) {
  const value = (name: string) => new RegExp(`^\\s*${name}\\s+REG_\\w+\\s+(.+?)\\s*$`, 'im').exec(text)?.[1] ?? ''
  return windowsProxy(value('ProxyEnable'), value('ProxyServer'))
}

/** 解析 macOS `scutil --proxy` 的键值对，HTTPS 优先、其次 HTTP */
export function parseScutilProxy(text: string) {
  const values = new Map<string, string>()
  for (const line of text.split('\n')) {
    const m = /^\s*([A-Za-z]+)\s*:\s*(.+?)\s*$/.exec(line)
    if (m) values.set(m[1], m[2])
  }
  const pick = (scheme: string) => {
    if (values.get(`${scheme}Enable`) !== '1') return ''
    const host = values.get(`${scheme}Proxy`) ?? ''
    const port = values.get(`${scheme}Port`) ?? ''
    return host ? httpProxy(port ? `${host}:${port}` : host) : ''
  }
  return dedupe([pick('HTTPS'), pick('HTTP')].filter(Boolean))
}

function run(cmd: string, args: string[]) {
  return new Promise<string>((resolve, reject) => {
    execFile(cmd, args, { timeout: 2000, windowsHide: true, encoding: 'utf8' }, (e, out) => {
      if (e) reject(e)
      else resolve(out)
    })
  })
}

let systemCache: { at: number; list: string[] } | undefined // 模块状态：缓存，丢了重算

/** 系统里配置的代理；Linux 等平台没有统一的读取方式，交给环境变量 */
export async function systemProxies(): Promise<string[]> {
  if (systemCache && Date.now() - systemCache.at < SYSTEM_TTL) return systemCache.list
  let list: string[] = []
  try {
    if (process.platform === 'win32') list = parseWindowsProxy(await run('reg', ['query', REG_KEY]))
    else if (process.platform === 'darwin') list = parseScutilProxy(await run('scutil', ['--proxy']))
  } catch {
    // 读不到系统代理不算错误：后面还有端口探测
  }
  systemCache = { at: Date.now(), list }
  return list
}

/**
 * 确认代理确实在运行并且能转发 HTTPS：向它发 CONNECT，看到 200（或要认证的 407）才算。
 * 只连端口不够：有些软件的其它服务也占着端口，但并没用代理。
 */
export function probeProxy(proxy: string, timeoutMs = PROBE_TIMEOUT_MS, target = 'api.github.com') {
  return new Promise<boolean>((resolve) => {
    let url: URL
    try {
      url = new URL(proxy)
    } catch {
      return resolve(false)
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return resolve(false)
    const host = url.hostname.replace(/^\[|\]$/g, '')
    const port = Number(url.port) || (url.protocol === 'https:' ? 443 : 80)
    const auth = url.username
      ? 'Basic ' +
        Buffer.from(`${decodeURIComponent(url.username)}:${decodeURIComponent(url.password)}`).toString('base64')
      : ''
    const request = url.protocol === 'https:' ? httpsRequest : httpRequest
    const req = request({
      host,
      port,
      method: 'CONNECT',
      path: `${target}:443`,
      headers: { host: `${target}:443`, ...(auth ? { 'proxy-authorization': auth } : {}) },
      timeout: timeoutMs,
      servername: host,
    } as HttpsRequestOptions)
    let settled = false
    let guard: ReturnType<typeof setTimeout> | undefined
    const finish = (ok: boolean) => {
      if (settled) return
      settled = true
      if (guard) clearTimeout(guard)
      resolve(ok)
    }
    // req 的 timeout 是 socket 空闲超时，连接阶段（DNS / TCP 握手）卡住时不一定触发；
    // 没人接管的探测不能把一次更新拖住，自己再兜一条硬超时
    guard = setTimeout(() => {
      finish(false)
      req.destroy()
    }, timeoutMs)
    guard.unref?.()
    req.on('connect', (res, socket) => {
      socket.destroy()
      // 407：代理活着，只是要账号密码（地址里带了就会由 ProxyAgent 发过去）
      finish(res.statusCode === 200 || res.statusCode === 407)
    })
    req.on('timeout', () => {
      finish(false)
      req.destroy()
    })
    req.on('error', () => finish(false))
    req.end()
  })
}

/** 探测候选：系统代理 + 全部本地端口。并发探测，总耗时约等于一次握手超时，多几个端口不会变慢 */
export function localProxyCandidates(system: string[], ports: number[] = LOCAL_PROXY_PORTS) {
  // 默认端口用 DEFAULT_PROXY_URL，其它端口按本机地址拼：以后默认地址换主机或带认证时两边不会不一致
  const local = ports.map((port) => (port === DEFAULT_PROXY_PORT ? DEFAULT_PROXY_URL : `http://127.0.0.1:${port}`))
  return dedupe([...system.map(httpProxy).filter(Boolean), ...local])
}

/**
 * 从探测结果里挑真正要试的：系统代理全部保留（通常是用户自己配的），
 * 本地端口按顺序最多 MAX_LOCAL_PROXIES 个。默认端口排在 LOCAL_PROXY_PORTS 的前几位，不会被 Clash 的端口挤掉（顺序见 `shared/proxy.ts`）。
 */
export function pickLocalProxies(system: string[], alive: string[], max = MAX_LOCAL_PROXIES) {
  const sys = dedupe(system.map(httpProxy).filter(Boolean))
  const local = dedupe(alive.filter((proxy) => !sys.includes(proxy)))
  return [...sys.filter((proxy) => alive.includes(proxy)), ...local.slice(0, Math.max(0, max))]
}

interface ProxyCache {
  at: number
  list: string[]
  ttl: number
}

let localCache: ProxyCache | undefined // 模块状态：缓存，丢了重算

/** 探测本机正在运行的代理；同时探测所有候选，总耗时约等于一次握手超时 */
export async function localProxies(): Promise<string[]> {
  if (localCache && Date.now() - localCache.at < localCache.ttl) return localCache.list
  const system = await systemProxies()
  const candidates = localProxyCandidates(system)
  const alive = await Promise.all(candidates.map((proxy) => probeProxy(proxy)))
  const list = pickLocalProxies(
    system,
    candidates.filter((_, i) => alive[i]),
  )
  localCache = { at: Date.now(), list, ttl: list.length ? FOUND_TTL : MISS_TTL }
  return list
}

/**
 * 设置页「检测本机代理」：不走缓存，重新读系统代理、并发探测全部候选，列出能转发 HTTPS 的 http 代理。
 * 系统代理在前（用户自己在代理软件里开的），其次按 LOCAL_PROXY_PORTS 的顺序。顺手刷新回退用的缓存。
 */
export async function detectProxies(): Promise<DetectedProxy[]> {
  systemCache = undefined
  const system = await systemProxies()
  const candidates = localProxyCandidates(system)
  const alive = await Promise.all(candidates.map((proxy) => probeProxy(proxy)))
  const found = candidates.filter((_, i) => alive[i])
  const list = pickLocalProxies(system, found)
  localCache = { at: Date.now(), list, ttl: list.length ? FOUND_TTL : MISS_TTL }
  const sys = new Set(system.map(httpProxy).filter(Boolean))
  return found.map((url) => ({ url, source: sys.has(url) ? 'system' : 'port' }))
}

/** 某个代理请求失败后算出的新缓存：去掉它；全都不行了就按「没找到」的短间隔重新探测 */
export function dropBadProxy(cache: ProxyCache, proxy: string): ProxyCache {
  const list = cache.list.filter((x) => x !== proxy)
  return list.length === cache.list.length ? cache : { ...cache, list, ttl: list.length ? cache.ttl : MISS_TTL }
}

/** 某个代理请求失败：从探测结果里去掉，下次重新确认（代理软件关掉后也能重新检测） */
export function markProxyBad(proxy: string, cache: ProxyCache | undefined = localCache): ProxyCache | undefined {
  if (!cache) return undefined
  const next = dropBadProxy(cache, proxy)
  if (cache === localCache) localCache = next
  return next
}

/**
 * 尝试顺序：配置的代理（有的话）→ 本机代理 → 直连。
 * 空字符串表示直连；同一个地址只试一次。
 */
export function attemptOrder(configured: string | undefined, discovered: string[]) {
  return dedupe(configured ? [configured, ...discovered, ''] : ['', ...discovered])
}

const dispatchers = new Map<string, Dispatcher>() // 模块状态：会话，跟着进程或连接一起没

function dispatcherFor(key: string) {
  let dispatcher = dispatchers.get(key)
  if (!dispatcher) {
    dispatcher = new ProxyAgent(key)
    dispatchers.set(key, dispatcher)
  }
  return dispatcher
}

/**
 * 这次请求一开始走哪条路：设置里的代理优先，其次环境变量，再其次系统代理（这两条 NO_PROXY 生效），最后直连。
 * 系统代理（Windows 注册表 / macOS scutil）要放在直连前面：用户开了 Clash、v2rayN 的「系统代理」却没在设置里填时，
 * 以前先直连，而国内直连 GitHub 往往能连上、只是被限速到几十 KB/s，请求没失败就不会换到代理，
 * 更新包下载就一直卡在龟速上（2026-11-04 用户反馈「开了代理下载还是很慢」）。
 * set 传的是「实际生效的地址」（已经过了 configuredProxy 的开关判断），这里不再看开关。
 * 设置里填的地址没写协议时补 http://，否则 ProxyAgent 解析不了；socks 这类不支持的照原样传下去，
 * 请求失败后按正常回退处理。
 */
export function planFor(
  url: string,
  set: string,
  env: string,
  noProxyValue = process.env.NO_PROXY ?? process.env.no_proxy ?? '',
  system: string[] = [],
): ProxyPlan {
  if (isLocalUrl(url)) return { kind: 'direct', fallback: false }
  if (set.trim()) {
    const key = httpProxy(set) || set.trim()
    return { kind: 'proxy', key, shown: redact(key) }
  }
  const sys = system.map(httpProxy).find(Boolean) ?? ''
  if (!env && !sys) return { kind: 'direct', fallback: true }
  if (noProxy(url, noProxyValue)) return { kind: 'direct', fallback: false }
  if (env) return { kind: 'proxy', key: env, shown: redact(env) }
  return { kind: 'proxy', key: sys, shown: redact(sys), system: true }
}

/**
 * 设置里实际生效的代理地址。开关关着时按「没填」处理：只是不用这里的地址，
 * defaultPlan 在开关关着时已经直接走 DIRECT_ONLY，这里的判断留给只看地址的调用方。
 */
export function configuredProxy(s: { proxy: string; networkProxyEnabled: boolean }) {
  return s.networkProxyEnabled ? s.proxy.trim() : ''
}

/**
 * 「使用代理」开关关着：一律直连，不用填的地址，也不用环境变量、系统代理和本机代理探测。
 * 用户定（2026-11-21）：开关关了还偷偷走代理，代理软件没开时下载就卡在连不上的代理上。
 */
export const DIRECT_ONLY: ProxyPlan = { kind: 'direct', fallback: false }

/**
 * 开关打开时：设置里填的地址优先；没填时用环境变量（这时 NO_PROXY 也照常生效）、系统代理，失败后再找本机代理。
 * 开关关着时只直连（DIRECT_ONLY）。
 * 导出给 npm 这类子进程用：子进程不经过 netFetch，要按同一个顺序把代理交给它（见 server/npm-env.ts）。
 */
export async function defaultPlan(url: string): Promise<ProxyPlan> {
  let set = ''
  try {
    const s = await getSettings()
    if (!s.networkProxyEnabled) return DIRECT_ONLY
    set = configuredProxy(s)
  } catch {
    // 设置读不出来时按没填处理，仍然可以走环境变量和自动检测
  }
  const env = ENV_PROXY.map((k) => process.env[k]).find(Boolean) ?? ''
  // 设置和环境变量都没有时才读系统代理：读一次是一条 reg / scutil 命令，结果缓存 60 秒
  const system = set || env || isLocalUrl(url) ? [] : await systemProxies()
  return planFor(url, set, env, undefined, system)
}

const defaultDeps: NetDeps = {
  direct: (url, init) => fetch(url, init),
  viaProxy: (url, init, key) =>
    proxyFetch(url, { ...(init as object), dispatcher: dispatcherFor(key) }) as unknown as Promise<Response>,
  plan: defaultPlan,
  discover: localProxies,
  proxyFailed: markProxyBad,
  token: githubToken,
}

/**
 * GitHub API 的令牌：环境变量 GITHUB_TOKEN / GH_TOKEN 优先，没有就用设置「授权」里已登录的 gh。
 * 不登录每小时只有 60 次，查更新、下载更新包、兜底取仓库文件很快就用完；带上令牌是 5000 次。
 * 只给 api.github.com：镜像、jsDelivr 是第三方，令牌不能发过去（跟随跳转到别的主机时 fetch 也会去掉它）。
 */
export async function githubToken(url: string): Promise<string | undefined> {
  let host = ''
  try {
    host = new URL(url).hostname.toLowerCase()
  } catch {
    return undefined
  }
  if (host !== 'api.github.com') return undefined
  const env = process.env.GITHUB_TOKEN || process.env.GH_TOKEN
  if (env) return env
  // 动态引入：integrations 依赖链较长，网络层不在模块加载时就拉进来
  const { integrationToken } = await import('./integrations.ts')
  return (await integrationToken(host).catch(() => undefined))?.token
}

/** 已有 Authorization 时不动（调用方自己带了令牌） */
async function withToken(deps: NetDeps, url: string, init: RequestInit): Promise<RequestInit> {
  if (!deps.token) return init
  const headers = new Headers(init.headers)
  if (headers.has('authorization')) return init
  const token = await deps.token(url).catch(() => undefined)
  if (!token) return init
  headers.set('Authorization', `Bearer ${token}`)
  return { ...init, headers }
}

type TryResult = { ok: true; response: Response } | { ok: false; error: unknown; cancelled: boolean }

/**
 * 每次尝试单独计时：上一次因为 timeoutMs 超时了，下一次要能重新计时。
 * 外部 signal 只用于调用方取消或它自己的总预算用完，一中止就整体停下（见 cancelled）。
 */
function attemptControl(external: AbortSignal | null | undefined, timeoutMs?: number) {
  const ac = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  const forward = () => ac.abort(external?.reason)
  if (external) {
    if (external.aborted) forward()
    else external.addEventListener('abort', forward, { once: true })
  }
  if (timeoutMs && timeoutMs > 0) {
    timer = setTimeout(() => {
      const reason = new Error('The operation was aborted due to timeout')
      reason.name = 'TimeoutError'
      ac.abort(reason)
    }, timeoutMs)
    timer.unref?.()
  }
  return {
    signal: ac.signal,
    /** 响应头拿到了：不再计超时，但外部取消仍然要能中断之后读 body */
    settle: () => {
      if (timer) clearTimeout(timer)
      timer = undefined
    },
    dispose: () => {
      if (timer) clearTimeout(timer)
      timer = undefined
      external?.removeEventListener('abort', forward)
    },
  }
}

/**
 * 调用方中止（主动取消，或它用 AbortSignal.timeout 给自己的总预算用完）：
 * 不再换路径，把原因原样报出去。换路径只由我们自己每次尝试的 timeoutMs 触发。
 */
function cancelled(signal: AbortSignal | null | undefined) {
  return !!signal?.aborted
}

// 模块状态：常量，加载后不改。连都没连上的错误码
const NOT_CONNECTED = new Set([
  'ENOTFOUND',
  'EAI_AGAIN',
  'ECONNREFUSED',
  'ENETUNREACH',
  'EHOSTUNREACH',
  'ETIMEDOUT',
  'UND_ERR_CONNECT_TIMEOUT',
])
/** 请求肯定没送到：没连上、代理不肯转发、TLS 没握完手。其余的（连上以后断开、一直不回）都可能已经送到了 */
export function neverSent(e: unknown): boolean {
  for (let x = e as (Error & { code?: string }) | undefined; x; x = x.cause as typeof x)
    if (NOT_CONNECTED.has(x.code ?? '') || /HTTP Tunneling|before secure TLS|certificate/i.test(x.message)) return true
  return false
}

async function tryOnce(
  deps: NetDeps,
  url: string,
  init: RequestInit,
  attempt: Attempt,
  timeoutMs: number | undefined,
): Promise<TryResult> {
  const control = attemptControl(init.signal, timeoutMs)
  try {
    const request = { ...init, signal: control.signal }
    const response = attempt.key ? await deps.viaProxy(url, request, attempt.key) : await deps.direct(url, request)
    control.settle()
    return { ok: true, response }
  } catch (error) {
    control.dispose()
    return { ok: false, error, cancelled: cancelled(init.signal) }
  }
}

function pathLabel(attempt: Attempt) {
  if (attempt.source === 'direct') return t('直连')
  if (attempt.source === 'configured') return t('代理 {proxy}', { proxy: attempt.shown })
  return t('本机代理 {proxy}', { proxy: attempt.shown })
}

/** 最终失败的文案：原来的原因 + 试过哪些路径 + 有没有找到本机代理 */
function failure(error: unknown, tried: Attempt[], probed: boolean, stop: boolean) {
  const last = tried[tried.length - 1] ?? { key: '', shown: '', source: 'direct' as const }
  const base = last.source === 'direct' ? netError(error) : netError(error, last.shown)
  if (stop) return new Error(base, { cause: error })
  let message = base
  // 最后一条也是代理时，netError 的代理文案不会再提设置页；需求要求这条提示始终保留
  if (last.source !== 'direct') message += ' ' + t('访问不了 GitHub 时，可以在「设置 · 网络与代理」里填写本机代理。')
  if (tried.length > 1) {
    message += ' ' + t('尝试过的路径：{paths}。', { paths: tried.map(pathLabel).join('、') })
  }
  if (probed && !tried.some((a) => a.source === 'local')) message += ' ' + t('没有发现运行中的本机代理。')
  return new Error(message, { cause: error })
}

export async function netFetchWith(deps: NetDeps, url: string, init: NetInit = {}): Promise<Response> {
  const { timeoutMs, onAttempt, once, ...rest } = init
  const request = await withToken(deps, url, rest)
  const plan = await deps.plan(url).catch((): ProxyPlan => ({ kind: 'direct', fallback: true }))
  const first: Attempt =
    plan.kind === 'proxy'
      ? { key: plan.key, shown: plan.shown, source: plan.system ? 'local' : 'configured' }
      : { key: '', shown: '', source: 'direct' }
  const tried = [first]

  onAttempt?.()
  const started = await tryOnce(deps, url, request, first, timeoutMs)
  if (started.ok) return started.response
  if (started.cancelled || (once && !neverSent(started.error))) throw failure(started.error, tried, false, true)

  let error = started.error
  let probed = false
  const fallback = plan.kind === 'direct' ? plan.fallback : true
  if (fallback) {
    probed = true
    const discovered = await deps.discover().catch(() => [] as string[])
    for (const key of attemptOrder(plan.kind === 'proxy' ? plan.key : undefined, discovered).slice(1)) {
      const attempt: Attempt = key
        ? { key, shown: redact(key), source: 'local' }
        : { key: '', shown: '', source: 'direct' }
      tried.push(attempt)
      onAttempt?.()
      const result = await tryOnce(deps, url, request, attempt, timeoutMs)
      if (result.ok) return result.response
      if (result.cancelled || (once && !neverSent(result.error))) throw failure(result.error, tried, probed, true)
      error = result.error
      if (attempt.key) deps.proxyFailed?.(attempt.key)
    }
  }
  throw failure(error, tried, probed, false)
}

/** 和 fetch 一样用；有代理时经过代理，连不上时自动换本机代理再试；GitHub 的地址再按「下载来源」换地方取 */
export async function netFetch(url: string, init: NetInit = {}): Promise<Response> {
  return fetchViaSources(sourcesDeps, url, init)
}

/** 单个地址、只带代理回退的请求（设置页按来源逐个检测时用，不再换来源） */
export function netFetchDirect(url: string, init: NetInit = {}): Promise<Response> {
  return netFetchWith(defaultDeps, url, init)
}

const sourcesDeps: SourcesDeps = {
  fetch: (url, init) => netFetchWith(defaultDeps, url, init),
  sources: async () => (await getSettings()).githubSources,
  reason: (e) => netReason((e as Error)?.cause ?? e),
}

/** 一句话原因，不带「去设置里填代理」的提示（多来源的失败信息里每个来源一条，提示只说一次） */
export function netReason(e: unknown): string {
  const err = e as Error & { cause?: { code?: string; message?: string } }
  const code = err.cause?.code ?? (err as { code?: string }).code ?? ''
  const why =
    err.name === 'TimeoutError' || /TIMEOUT/i.test(code)
      ? t('连接超时')
      : code === 'ENOTFOUND' || code === 'EAI_AGAIN'
        ? t('域名解析失败')
        : code === 'ECONNREFUSED'
          ? t('连接被拒绝')
          : code === 'ECONNRESET'
            ? t('连接被重置')
            : /certificate|CERT/i.test(code + (err.cause?.message ?? ''))
              ? t('证书校验失败')
              : ''
  const detail = [why, code, err.cause?.message && err.cause.message !== err.message ? err.cause.message : '']
    .filter(Boolean)
    .join(' · ')
  return detail ? `${err.message}（${detail}）` : err.message
}

/** 把「fetch failed」换成能看懂的原因：真正的原因在 cause 里（连不上、超时、DNS 解析失败…） */
export function netError(e: unknown, proxy = ''): string {
  const base = netReason(e)
  return proxy
    ? t('{error}。当前使用代理 {proxy}，请确认代理能访问 GitHub。', { error: base, proxy })
    : t('{error}。访问不了 GitHub 时，可以在「设置 · 网络与代理」里填写本机代理。', { error: base })
}
