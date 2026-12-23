/**
 * 「程序走代理」的运行时状态，以及拼给页面的整份概览。一变就整份推（PageSignal app-proxy），页面不轮询。
 * 各部分（内核、检测、接管组件）只改这里的状态再调 push，不互相调。
 */
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { z } from 'zod'
import { t } from '../../../shared/i18n.ts'
import { MIHOMO_VERSION } from '../../../shared/tools/app-proxy/packages.ts'
import { online, programState } from '../../../shared/tools/app-proxy/status.ts'
import {
  AppProxyEvent,
  type AppProxyConfig,
  type AppProxyJob,
  type AppProxyNode,
  type AppProxyOverview,
  type AppProxyStep,
  type CaptureStatus,
  type ExitInfo,
  type ProgramFile,
  type ProgramStatus,
  type ProxyCheck,
  type ProxyStatus,
} from '../../../shared/tools/app-proxy/schema.ts'
import { log } from '../../log.ts'
import { signalPages } from '../../page-events.ts'
import { writeJsonAtomic } from '../../store.ts'
import { kernelReady } from './packages.ts'
import { APP_PROXY_DIR, configNotice, loadConfig, readNodes } from './store.ts'

const HOUR = 3_600_000

export interface ProxyRuntime {
  state: ProxyStatus['state']
  since: number
  ms: number | null
  why: string
  broken: ProxyStatus['broken']
  node: string
  nodeMs: number | null
  exit: ExitInfo | null
  checks: ProxyCheck[]
  /** 断线的起止，算「今天断过几次」；还没恢复的 end 是 0 */
  downs: { at: number; end: number }[]
}

// 模块状态：会话，跟着面板进程；重启后重新检测一遍就有
export const rt = {
  kernel: { state: 'off' as AppProxyOverview['kernel']['state'], error: '' },
  capture: {
    supported: false,
    engine: '',
    version: '',
    state: 'missing',
    detail: '',
    guard: 'missing',
  } as CaptureStatus,
  proxies: new Map<string, ProxyRuntime>(),
  programs: new Map<string, ProgramStatus>(),
  /** 程序文件不在了、有同名的没进名单（files.ts 查）；没问题的不记 */
  files: new Map<string, ProgramFile>(),
  /** 每个订阅各节点最近一次测速 */
  delays: new Map<string, Record<string, number | null>>(),
  /** 端口被别的程序占了、没起来的程序 */
  portErrors: new Map<string, string>(),
  /** 电脑上开着的别的代理，host:port */
  localProxies: [] as string[],
  busy: new Set<string>(),
}

export function proxyRt(id: string): ProxyRuntime {
  let r = rt.proxies.get(id)
  if (!r) {
    r = {
      state: 'checking',
      since: Date.now(),
      ms: null,
      why: '',
      broken: '',
      node: '',
      nodeMs: null,
      exit: null,
      checks: [],
      downs: [],
    }
    rt.proxies.set(id, r)
  }
  return r
}

// —— 最近发生的事 ——

const EVENTS_FILE = path.join(APP_PROXY_DIR, 'events.json')
const KEEP = 300
let events: AppProxyEvent[] | undefined // 模块状态：缓存，丢了从文件读回
let saveTimer: NodeJS.Timeout | undefined // 模块状态：会话，合并写盘的定时器

async function loadEvents() {
  if (events) return events
  const raw = await readFile(EVENTS_FILE, 'utf8').catch(() => '')
  try {
    events ??= raw ? z.array(AppProxyEvent).parse(JSON.parse(raw)) : []
  } catch {
    // 记录文件坏了不影响使用，从空的开始
    events ??= []
  }
  return events
}

function saveEvents(list: AppProxyEvent[]) {
  push()
  if (saveTimer) return
  saveTimer = setTimeout(() => {
    saveTimer = undefined
    void writeJsonAtomic(EVENTS_FILE, list, true, 0o600).catch((e) =>
      log.warn('app-proxy', '事件记录没存上', { error: (e as Error).message }),
    )
  }, 2000)
  saveTimer.unref?.()
}

/** 记一件事，新的在前；of 是相关的程序和代理 id */
export function note(tone: AppProxyEvent['tone'], text: string, of: string[]) {
  void loadEvents().then((list) => {
    list.unshift({ at: Date.now(), tone, text, of: of.filter(Boolean) })
    list.length = Math.min(list.length, KEEP)
    saveEvents(list)
  })
}

/** 清空一个程序或代理的记录；一件事和几项有关时，别的那几项还看得到 */
export async function clearEvents(id: string) {
  const list = await loadEvents()
  for (const e of list) e.of = e.of.filter((x) => x !== id)
  list.splice(0, list.length, ...list.filter((e) => e.of.length))
  saveEvents(list)
}

// —— 程序的状态 ——

/** 按现在的配置和检测结果重算每个程序的状态；能不能联网变了就记一条 */
export function refreshPrograms(config: AppProxyConfig) {
  const proxies = Object.fromEntries([...rt.proxies].map(([id, r]) => [id, r]))
  const world = {
    config,
    kernel: rt.kernel.state === 'running',
    kernelError: rt.kernel.error,
    capture: rt.capture,
    proxies,
  }
  const seen = new Set<string>()
  for (const a of config.programs) {
    seen.add(a.id)
    const portError = rt.portErrors.get(a.id)
    const now = portError ? { state: 'core' as const, proxy: '', why: portError } : programState(world, a)
    const old = rt.programs.get(a.id)
    if (old?.state === now.state && old.proxy === now.proxy) {
      old.why = now.why
      continue
    }
    rt.programs.set(a.id, { ...now, since: Date.now() })
    // 开关是用户自己拨的，拨的地方记；这里只记代理通断带来的变化。刚启动时的第一次不算
    if (!old || old.state === 'off' || now.state === 'off' || old.state === 'alloff' || now.state === 'alloff') continue
    if (now.state === 'down') note('err', t('{why}，已断网', { why: now.why }), [a.id])
    else if (now.state === 'on' && (old.state === 'down' || old.state === 'core'))
      note('ok', t('恢复了，断网 {time}', { time: duration(Date.now() - old.since) }), [a.id])
    else if (now.state === 'core' && online(old.state)) note('err', t('{why}，已断网', { why: now.why }), [a.id])
  }
  for (const id of rt.programs.keys()) if (!seen.has(id)) rt.programs.delete(id)
}

export function duration(ms: number) {
  const s = Math.max(1, Math.round(ms / 1000))
  if (s < 60) return t('{n} 秒', { n: s })
  if (s < 3600) return t('{n} 分钟', { n: Math.round(s / 60) })
  return t('{n} 小时', { n: Math.round(s / 360) / 10 })
}

// —— 作业 ——

let job: AppProxyJob | null = null // 模块状态：会话，同一时间只跑一个安装 / 卸载
export const currentJob = () => job

export function beginJob(kind: AppProxyJob['kind'], steps: Pick<AppProxyStep, 'id' | 'title'>[]) {
  if (job?.running) throw new Error(t('上一次安装还没做完'))
  job = { kind, steps: steps.map((s) => ({ ...s, state: 'wait', detail: '' })), running: true, error: '' }
  push()
}

/** 改一步的状态；进入 run 时把前面还在 run 的标成 ok */
export function step(id: string, patch: Partial<AppProxyStep>, now = true) {
  const s = job?.steps.find((x) => x.id === id)
  if (!job || !s) return
  if (patch.state === 'run') for (const x of job.steps) if (x !== s && x.state === 'run') x.state = 'ok'
  Object.assign(s, patch)
  push(now)
}

export function endJob(error = '') {
  if (!job) return
  job.running = false
  job.error = error
  for (const s of job.steps) {
    if (s.state === 'run') s.state = error ? 'fail' : 'ok'
    if (error && s.state === 'wait') s.state = 'skip'
  }
  // 装好了就收起来：页面上直接显示组件的状态
  if (!error) job = null
  push()
}

export function clearJob() {
  if (job?.running) return
  job = null
  push()
}

// —— 概览 ——

function proxyStatus(r: ProxyRuntime, enabled: boolean): ProxyStatus {
  const now = Date.now()
  const today = new Date().setHours(0, 0, 0, 0)
  const downs = r.downs.filter((d) => (d.end || now) > today)
  return {
    state: enabled ? r.state : 'off',
    since: r.since,
    ms: r.ms,
    why: r.why,
    broken: r.broken,
    node: r.node,
    nodeMs: r.nodeMs,
    exit: r.exit,
    checks: r.checks.filter((c) => c.at > now - HOUR),
    downToday: { times: downs.length, ms: downs.reduce((n, d) => n + (d.end || now) - Math.max(d.at, today), 0) },
  }
}

export async function overview(): Promise<AppProxyOverview> {
  const config = await loadConfig()
  refreshPrograms(config)
  const nodes: Record<string, AppProxyNode[]> = {}
  for (const p of config.proxies) {
    if (p.kind !== 'sub') continue
    const ms = rt.delays.get(p.id) ?? {}
    nodes[p.id] = (await readNodes(p.id)).map((n) => ({ ...n, ms: ms[n.name] }))
  }
  const broken = configNotice()
  return {
    config,
    // 没装接管组件时没有谁在拦
    configNotice:
      broken && rt.capture.state !== 'missing' ? `${broken}\n${t('原来名单里的程序在重新设置之前一直断网。')}` : broken,
    capture: rt.capture,
    kernel: { name: 'mihomo', version: MIHOMO_VERSION, ready: kernelReady(), ...rt.kernel },
    programs: Object.fromEntries(rt.programs),
    files: Object.fromEntries(rt.files),
    proxies: Object.fromEntries(config.proxies.map((p) => [p.id, proxyStatus(proxyRt(p.id), p.enabled)])),
    nodes,
    events: (await loadEvents()).slice(0, 200),
    job,
    localProxies: rt.localProxies,
    busy: [...rt.busy],
  }
}

let pushTimer: NodeJS.Timeout | undefined // 模块状态：会话，合并推送的定时器
/** 推给打开着的页面：状态变化 60 毫秒内合成一次，下载进度这类高频的 400 毫秒 */
export function push(now = true) {
  if (pushTimer && !now) return
  clearTimeout(pushTimer)
  pushTimer = setTimeout(
    () => {
      pushTimer = undefined
      void overview().then((o) => signalPages({ type: 'app-proxy', overview: o }))
    },
    now ? 60 : 400,
  )
  pushTimer.unref?.()
}
