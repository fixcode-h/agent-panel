/**
 * 检测：每分钟从头到尾测一次每个开着的代理，断了每 10 秒试一次，通了自动恢复；顺便看它转不转 UDP。
 * 只影响页面上的状态：真正拦住程序的是「除了这个代理没有别的出路」（shared/tools/app-proxy/kernel-config.ts），不靠这里判断。
 */
import { t } from '../../../shared/i18n.ts'
import { allNodes, realProxy, usableNodes } from '../../../shared/tools/app-proxy/kernel-config.ts'
import { dialErrorText, parseKernelLine } from '../../../shared/tools/app-proxy/kernel-log.ts'
import type { AppProxyConfig, AppProxyItem, ProxyStatus } from '../../../shared/tools/app-proxy/schema.ts'
import { closedBy, usersOf } from '../../../shared/tools/app-proxy/status.ts'
import { log } from '../../log.ts'
import { exitInfo } from './exit-ip.ts'
import { checkPort, kernel, kernelUp, onKernel, onKernelLog } from './kernel.ts'
import { duration, note, proxyRt, push, rt } from './state.ts'
import { loadConfig, patchConfig, readNodes } from './store.ts'
import { TEST_URL } from './test-urls.ts'
import { udpWorks } from './udp-probe.ts'

const EVERY = 60_000
const EVERY_DOWN = 10_000
const EXIT_TTL = 30 * 60_000

// 模块状态：会话，下一次检测的定时器
let timer: NodeJS.Timeout | undefined
// 模块状态：会话，正在检测的代理：定时的和用户点的碰上时共用一次
const running = new Map<string, Promise<void>>()
type TickFn = () => Promise<void>
// 模块状态：接线，启动时登记：跟着每分钟的检测一起做的事（看接管组件、更新订阅）
const tickSubs = new Set<TickFn>()
export const onTick = (fn: TickFn) => tickSubs.add(fn)
// 模块状态：会话，每个代理最近一次连不上的原因（从内核日志读）
const lastError = new Map<string, string>()

onKernelLog((_level, msg) => {
  const l = parseKernelLine(msg)
  if (l?.kind === 'fail' && l.group.startsWith('real-')) lastError.set(l.group.slice(5), l.error)
})

const q = encodeURIComponent
const measure = (path: string, timeout = 6000) =>
  kernel<{ delay: number }>('GET', `${path}?url=${q(TEST_URL)}&timeout=${timeout}`, undefined, timeout + 2000).then(
    (r) => r.delay,
    () => null,
  )
const delay = (name: string) => measure(`/proxies/${q(name)}/delay`)

/** 测一个订阅的全部节点；结果也让「自动挑最快」用上 */
export async function testNodes(id: string) {
  const nodes = await readNodes(id)
  const got = await kernel<Record<string, number>>(
    'GET',
    `/group/${q(allNodes(id))}/delay?url=${q(TEST_URL)}&timeout=6000`,
    undefined,
    9000,
  ).catch(() => ({}) as Record<string, number>)
  rt.delays.set(id, Object.fromEntries(nodes.map((n) => [n.name, got[n.name] ?? null])))
  push()
}

/** 只测一个节点，别的节点的结果留着 */
export async function testNode(id: string, name: string) {
  if (!(await readNodes(id)).some((n) => n.name === name)) throw new Error(t('订阅里已经没有这个节点了'))
  // 节点在订阅名下，内核的 /proxies 里没有它：照 delay() 那样测会回「找不到」，好好的节点显示成没测到
  const ms = await measure(`/providers/proxies/${q(id)}/${q(name)}/healthcheck`)
  rt.delays.set(id, { ...rt.delays.get(id), [name]: ms })
  push()
}

const currentNode = (id: string) =>
  kernel<{ now?: string }>('GET', `/proxies/${q(realProxy(id))}`).then(
    (r) => (r.now === 'REJECT' ? '' : (r.now ?? '')),
    () => '',
  )

/** 记一次检测的结果；通断变了就记一条、推给页面 */
function mark(
  p: AppProxyItem,
  config: AppProxyConfig,
  r: { ms: number | null; why?: string; broken?: ProxyStatus['broken'] },
) {
  const s = proxyRt(p.id)
  const now = Date.now()
  s.checks.push({ at: now, ms: r.ms })
  if (s.checks.length > 400) s.checks.splice(0, s.checks.length - 400)
  const state = r.ms === null ? 'down' : 'ok'
  s.ms = r.ms
  s.why = r.why ?? ''
  s.broken = r.broken ?? ''
  if (state !== s.state) {
    const n = usersOf(config, p.id).length
    if (state === 'down') {
      s.downs.push({ at: now, end: 0 })
      note(
        'err',
        n
          ? t('{why}，走它的 {n} 个程序在等它恢复', { why: s.why || t('连不上'), n })
          : t('{why}', { why: s.why || t('连不上') }),
        [p.id],
      )
    } else {
      const d = s.downs.at(-1)
      if (d && !d.end) {
        d.end = now
        note('ok', t('恢复，断了 {time}', { time: duration(now - d.at) }), [p.id])
      }
    }
    s.state = state
    s.since = now
    // 刚断：别等到下一分钟，10 秒后就再试
    if (state === 'down' && p.enabled) schedule(EVERY_DOWN)
  }
  push()
}

/** 订阅：测现在用的节点，不通就把节点重测一遍让内核换一个再试 */
async function checkSub(p: AppProxyItem & { kind: 'sub' }, config: AppProxyConfig) {
  if (!usableNodes(p, await readNodes(p.id)).length)
    return mark(p, config, { ms: null, why: t('没有能用的节点'), broken: 'node' })
  let ms = await delay(realProxy(p.id))
  if (ms === null) {
    await testNodes(p.id)
    ms = await delay(realProxy(p.id))
  }
  const s = proxyRt(p.id)
  const node = await currentNode(p.id)
  if (s.node && node && node !== s.node && p.enabled)
    note('ok', t('节点从「{from}」换到「{to}」', { from: s.node, to: node }), [
      p.id,
      ...usersOf(config, p.id).map((a) => a.id),
    ])
  if (node) s.node = node
  s.nodeMs = ms
  const fixed = p.mode === 'pick' && !p.autoNext
  mark(p, config, {
    ms,
    why: ms === null ? (fixed ? t('节点「{name}」连不上', { name: p.node }) : t('订阅里的节点都连不上')) : '',
    broken: ms === null ? 'node' : '',
  })
}

/** 静态 IP：从头到尾测；不通时分清是前面的节点断了还是静态 IP 自己断了 */
async function checkStatic(p: AppProxyItem & { kind: 'static' }, config: AppProxyConfig) {
  const s = proxyRt(p.id)
  const sub = p.through ? proxyRt(p.through) : null
  if (sub) {
    s.node = sub.node
    s.nodeMs = sub.nodeMs
  }
  if (p.through && !config.proxies.some((x) => x.id === p.through))
    return mark(p, config, { ms: null, why: t('先经过的订阅已经删掉了，给它另选一个'), broken: 'node' })
  const ms = (await delay(realProxy(p.id))) ?? (await delay(realProxy(p.id)))
  if (ms !== null) return mark(p, config, { ms })
  if (sub?.state === 'down') return mark(p, config, { ms: null, why: sub.why, broken: 'node' })
  // 再从检测入口真连一次：日志里才有连不上的原因；这一次通了就算通（测速的网站偶尔打不开）
  lastError.delete(p.id)
  const port = checkPort(p.id)
  const e = port ? await exitInfo(port, 8000).catch(() => null) : null
  if (e) return mark(p, config, { ms: e.ms })
  const why = lastError.get(p.id)
  mark(p, config, {
    ms: null,
    why: t('静态 IP 连不上：{why}', { why: why ? dialErrorText(why) : t('连接超时，没有回应') }),
    broken: 'static',
  })
}

async function checkExit(p: AppProxyItem) {
  const s = proxyRt(p.id)
  const port = checkPort(p.id)
  if (s.state !== 'ok' || !port) return
  const e = await exitInfo(port).catch((err: Error) => {
    log.info('app-proxy', '没查到出口 IP', { proxy: p.id, error: err.message })
    return null
  })
  if (!e) return
  s.exit = { ip: e.ip, country: e.country, city: e.city, at: e.at }
  push()
}

/**
 * 这条线路转不转 UDP。结果存进配置：面板重启后不用等测完才知道哪些程序的 UDP 能转。
 * 变了的话跟着检测做的事（onTick）会把接管名单换过去
 */
async function checkUdp(p: AppProxyItem) {
  const s = proxyRt(p.id)
  const port = checkPort(p.id)
  if (s.state !== 'ok' || !port) return
  // HTTP 代理没有 UDP 这回事
  const ok = !(p.kind === 'static' && p.protocol !== 'socks5') && (await udpWorks(port))
  s.udp = { at: Date.now(), node: s.node }
  const udp = ok ? 'yes' : 'no'
  if (p.udp === udp) return
  await patchConfig((c) => void Object.assign(c.proxies.find((x) => x.id === p.id) ?? {}, { udp }))
  log.info('app-proxy', ok ? '这条线路转 UDP' : '这条线路不转 UDP', { proxy: p.id })
  push()
}

/** 检测一个代理；force = 用户点的，出口 IP 也重新核对 */
export function checkProxy(id: string, force = false): Promise<void> {
  const cur = running.get(id)
  if (cur) return cur
  const run = async () => {
    const config = await loadConfig()
    const p = config.proxies.find((x) => x.id === id)
    if (!p || !p.enabled || !kernelUp()) return
    const closed = closedBy(config, id)
    if (closed) return mark(p, config, { ms: null, why: t('「{name}」关着', { name: closed.name }), broken: 'node' })
    if (p.kind === 'sub') await checkSub(p, config)
    else await checkStatic(p, config)
    const s = proxyRt(id)
    if (s.state === 'ok' && (force || !s.exit || Date.now() - s.exit.at > EXIT_TTL)) await checkExit(p)
    if (force || !p.udp || s.udp.node !== s.node || Date.now() - s.udp.at > EXIT_TTL) await checkUdp(p)
  }
  const p = run().finally(() => running.delete(id))
  running.set(id, p)
  return p
}

/** 全部测一遍：订阅先测，静态 IP 要看它前面的节点通不通 */
export async function checkAll() {
  const { proxies } = await loadConfig()
  await Promise.all(proxies.filter((p) => p.kind === 'sub').map((p) => checkProxy(p.id)))
  await Promise.all(proxies.filter((p) => p.kind === 'static').map((p) => checkProxy(p.id)))
}

async function tick() {
  if (!kernelUp()) return
  await checkAll().catch((e: Error) => log.warn('app-proxy', '检测出错', { error: e.message }))
  for (const fn of tickSubs) await fn().catch((e: Error) => log.warn('app-proxy', '例行检查出错', { error: e.message }))
  if (!kernelUp()) return
  const { proxies } = await loadConfig()
  const down = proxies.some((p) => p.enabled && rt.proxies.get(p.id)?.state === 'down')
  schedule(down ? EVERY_DOWN : EVERY)
}

function schedule(ms: number) {
  clearTimeout(timer)
  timer = setTimeout(() => void tick(), ms)
  timer.unref?.()
}

/** 刚换了配置：内核里的测速记录清掉了，马上重测一遍 */
export function recheckSoon() {
  clearTimeout(timer)
  void loadConfig()
    .then(async (c) => {
      for (const p of c.proxies) if (p.kind === 'sub' && p.enabled) await testNodes(p.id)
    })
    .then(tick)
}

onKernel((k) => {
  clearTimeout(timer)
  if (k) recheckSoon()
  else
    for (const s of rt.proxies.values()) Object.assign(s, { state: 'checking', since: Date.now(), ms: null, why: '' })
})
