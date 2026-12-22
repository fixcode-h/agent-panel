/**
 * 连接表：正在连的（内核每秒推一份）、最近断开的、被拦下的（从内核日志里读）。
 * 只推给打开着这个页面的浏览器；没人看时不向内核要连接表，日志照常读（被拦下的次数要一直记）。
 */
import { dialErrorText, parseKernelLine } from '../../../shared/tools/app-proxy/kernel-log.ts'
import type { AppProxyLive, LiveConn, PastConn } from '../../../shared/tools/app-proxy/schema.ts'
import { onPageClose, pageOpen, signalPages } from '../../page-events.ts'
import { onKernel, onKernelLog } from './kernel.ts'
import type { Controller } from './kernel-process.ts'
import { rt } from './state.ts'

/** 每个程序最多记这么多个网站 */
const MAX_HOSTS = 100

// 模块状态：会话，打开着这个页面的浏览器连接
const watchers = new Set<string>()
// 模块状态：会话，连过的和被拦下的网站，按「程序 网站」合并；重启面板后从空的开始
const opened = new Map<string, PastConn>()
const blocked = new Map<string, PastConn>() // 模块状态：会话，同上
// 模块状态：会话，最近一份正在连的，以及算速度用的上一次字节数
let conns: LiveConn[] = []
let lastBytes = new Map<string, { bytes: number; at: number }>() // 模块状态：会话，同上
let controller: Controller | null = null // 模块状态：会话，现在的内核
let socket: WebSocket | null = null // 模块状态：会话，向内核要连接表的那条连接
let pushTimer: NodeJS.Timeout | undefined // 模块状态：会话，合并推送的定时器

function bump(map: Map<string, PastConn>, program: string, host: string, why: string) {
  const key = `${program} ${host}`
  const old = map.get(key)
  // 删了再放：Map 按放进去的先后排，最近的在最后，超了从最前面丢
  map.delete(key)
  map.set(key, { program, host, why, times: (old?.times ?? 0) + 1, total: old?.total ?? 0, at: Date.now() })
  const mine = [...map.keys()].filter((k) => k.startsWith(`${program} `))
  if (mine.length > MAX_HOSTS) map.delete(mine[0]!)
}

onKernelLog((_level, msg) => {
  const l = parseKernelLine(msg)
  if (!l?.group.startsWith('p-')) return
  const program = l.group.slice(2)
  if (l.kind === 'open') bump(opened, program, l.host, '')
  else bump(blocked, program, l.host, rt.programs.get(program)?.why || (l.error ? dialErrorText(l.error) : ''))
  schedule()
})

interface RawConn {
  id: string
  upload: number
  download: number
  start: string
  chains: string[]
  metadata: { host: string; destinationIP: string; destinationPort: string; inboundName: string }
}

function take(raw: RawConn[]) {
  const now = Date.now()
  const next = new Map<string, { bytes: number; at: number }>()
  conns = []
  for (const c of raw) {
    const name = c.metadata.inboundName
    if (!name?.startsWith('p-') || c.chains.includes('REJECT')) continue
    const program = name.slice(2)
    const host = `${c.metadata.host || c.metadata.destinationIP}:${c.metadata.destinationPort}`
    const bytes = c.upload + c.download
    const old = lastBytes.get(c.id)
    const rate = old && now > old.at ? Math.max(0, ((bytes - old.bytes) * 1000) / (now - old.at)) : 0
    next.set(c.id, { bytes, at: now })
    conns.push({ id: c.id, program, host, rate: Math.round(rate), total: bytes, since: Date.parse(c.start) || now })
    const seen = opened.get(`${program} ${host}`)
    if (seen) seen.total = Math.max(seen.total, bytes)
  }
  lastBytes = next
  conns.sort((a, b) => b.rate - a.rate || b.since - a.since)
  schedule()
}

export function liveNow(): AppProxyLive {
  const on = new Set(conns.map((c) => `${c.program} ${c.host}`))
  return {
    conns,
    closed: [...opened]
      .filter(([k]) => !on.has(k))
      .map(([, v]) => v)
      .reverse(),
    blocked: [...blocked.values()].reverse(),
  }
}

function schedule() {
  if (pushTimer || !watchers.size) return
  pushTimer = setTimeout(() => {
    pushTimer = undefined
    signalPages({ type: 'app-proxy-live', live: liveNow() }, watchers)
  }, 200)
  pushTimer.unref?.()
}

function reconnect() {
  if (!watchers.size || !controller) {
    socket?.close()
    socket = null
    return
  }
  if (socket) return
  const s = new WebSocket(`ws://127.0.0.1:${controller.port}/connections?interval=1000&token=${controller.secret}`)
  socket = s
  s.onmessage = (e) => {
    if (socket !== s) return
    try {
      take((JSON.parse(String(e.data)) as { connections: RawConn[] | null }).connections ?? [])
    } catch {
      // 坏的一帧不影响下一帧
    }
  }
  s.onclose = () => {
    if (socket !== s) return
    socket = null
    conns = []
    lastBytes = new Map()
    // 内核还在却断了（少见）：隔一秒再连
    if (controller) setTimeout(reconnect, 1000).unref?.()
  }
}

onKernel((k) => {
  controller = k?.controller ?? null
  conns = []
  if (!k) socket?.close()
  reconnect()
  schedule()
})

/** 页面打开时登记自己；连接断了自动撤掉 */
export function watchLive(conn: string): AppProxyLive {
  if (pageOpen(conn)) watchers.add(conn)
  reconnect()
  return liveNow()
}
export function unwatchLive(conn: string) {
  watchers.delete(conn)
  reconnect()
}
onPageClose(unwatchLive)

/** 有没有人开着这个页面看 */
export const watched = () => watchers.size > 0

/** 清空一个程序最近断开、被拦下的记录。正在连的那些留着，断开后还要列出来 */
export function clearPast(id: string, what: 'closed' | 'blocked') {
  const on = new Set(conns.map((c) => `${c.program} ${c.host}`))
  const map = what === 'closed' ? opened : blocked
  for (const k of map.keys()) if (k.startsWith(`${id} `) && !(what === 'closed' && on.has(k))) map.delete(k)
  schedule()
}

/** 程序移除后清掉它的记录 */
export function forgetProgram(id: string) {
  for (const m of [opened, blocked]) for (const k of m.keys()) if (k.startsWith(`${id} `)) m.delete(k)
}
