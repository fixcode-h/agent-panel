/**
 * 代理内核（mihomo）：由面板起，面板退出它跟着停。名单里的程序的连接都送到它这里，
 * 它不在时这些程序连不上（接管组件把连接送到一个没人听的端口），不会改成直接上网。
 */
import { t } from '../../../shared/i18n.ts'
import {
  REJECT,
  buildKernelConfig,
  gateGroup,
  programGroup,
  proxyOf,
  realProxy,
} from '../../../shared/tools/app-proxy/kernel-config.ts'
import type { AppProxyConfig } from '../../../shared/tools/app-proxy/schema.ts'
import { closedBy } from '../../../shared/tools/app-proxy/status.ts'
import { log } from '../../log.ts'
import { freePort, kernelCall, newController, spawnKernel, type KernelProcess } from './kernel-process.ts'
import { ensureKernel, kernelReady } from './packages.ts'
import { push, rt } from './state.ts'
import { loadConfig, passwordKey, readNodes, secret, subFile } from './store.ts'
import { TEST_URL } from './test-urls.ts'

const BACKOFF = [1000, 2000, 5000, 15_000, 30_000]

// 模块状态：会话，正在跑的内核
let proc: KernelProcess | null = null
// 模块状态：会话，连续意外退出的次数，稳定跑过一阵清零
let crashes = 0
// 模块状态：会话，等着自动重启的定时器
let retry: NodeJS.Timeout | undefined
// 模块状态：排队，启动、换配置、停止依次做，连点开关不会同时起两个内核
let queue: Promise<unknown> = Promise.resolve()
// 模块状态：会话，每个代理的检测入口端口；跟着内核，重启后重新找
const checkPorts = new Map<string, number>()

type LogFn = (level: string, msg: string) => void
// 模块状态：会话，日志订阅方（live.ts），加载时登记一次
const logSubs = new Set<LogFn>()
type UpFn = (up: KernelProcess | null) => void
// 模块状态：会话，内核起来、停下时要跟着做事的（检测、连接表）
const upSubs = new Set<UpFn>()
export const onKernelLog = (fn: LogFn) => logSubs.add(fn)
export const onKernel = (fn: UpFn) => upSubs.add(fn)

export const checkPort = (id: string) => checkPorts.get(id)
export const kernelUp = () => !!proc

export function kernel<T>(method: string, url: string, body?: unknown, timeoutMs?: number): Promise<T> {
  if (!proc) return Promise.reject(new Error(t('代理内核没在运行')))
  return kernelCall<T>(proc.controller, method, url, body, timeoutMs)
}

function setState(state: typeof rt.kernel.state, error = '') {
  rt.kernel = { state, error }
  push()
}

function serial<T>(fn: () => Promise<T>): Promise<T> {
  const p = queue.then(fn, fn)
  queue = p.catch(() => {})
  return p
}

async function configFor(config: AppProxyConfig, controller: { port: number; secret: string }) {
  const passwords: Record<string, string> = {}
  const nodes: Record<string, { name: string; area: string }[]> = {}
  for (const p of config.proxies) {
    if (!checkPorts.has(p.id)) checkPorts.set(p.id, await freePort())
    if (p.kind === 'static') passwords[p.id] = await secret(passwordKey(p.id))
    else nodes[p.id] = await readNodes(p.id)
  }
  for (const id of checkPorts.keys()) if (!config.proxies.some((p) => p.id === id)) checkPorts.delete(id)
  return buildKernelConfig({
    config,
    passwords,
    nodes,
    controller,
    checkPorts: Object.fromEntries(checkPorts),
    subFile,
    testUrl: TEST_URL,
  })
}

const LISTEN_ERR = /^Listener (\S+) listen err: (.*)$/

function onLog(level: string, msg: string) {
  const l = LISTEN_ERR.exec(msg)
  if (l) {
    log.warn('app-proxy', '内核的本机端口没开起来', { name: l[1], error: l[2] })
    if (l[1]!.startsWith('p-')) rt.portErrors.set(l[1]!.slice(2), t('它的本机端口被别的程序占了'))
    push()
  }
  for (const fn of logSubs) fn(level, msg)
}

async function startNow() {
  clearTimeout(retry)
  retry = undefined
  const config = await loadConfig()
  if (proc || !config.proxies.length) return
  if (!kernelReady()) return setState('error', t('代理内核还没下载'))
  setState('starting')
  rt.portErrors.clear()
  checkPorts.clear()
  try {
    const bin = await ensureKernel({ onPercent: () => {}, onSource: () => {} })
    const controller = await newController()
    const p = await spawnKernel({ bin, controller, config: await configFor(config, controller), onLog })
    proc = p
    const at = Date.now()
    log.info('app-proxy', '代理内核已启动', { programs: config.programs.length, proxies: config.proxies.length })
    setState('running')
    for (const fn of upSubs) fn(p)
    void p.exited.then((r) => {
      if (proc !== p) return
      proc = null
      for (const fn of upSubs) fn(null)
      if (Date.now() - at > 60_000) crashes = 0
      log.warn('app-proxy', '代理内核退出了', { code: r.code, error: r.spawnError || r.stderr.slice(-300) })
      setState('error', t('代理内核退出了，正在重启'))
      again()
    })
  } catch (e) {
    setState('error', (e as Error).message)
    log.warn('app-proxy', '代理内核起不来', { error: (e as Error).message })
    again()
  }
}

function again() {
  retry = setTimeout(() => void startKernel(), BACKOFF[Math.min(crashes++, BACKOFF.length - 1)])
  retry.unref?.()
}

export const startKernel = () => serial(startNow)

export const stopKernel = () =>
  serial(async () => {
    clearTimeout(retry)
    crashes = 0
    const p = proc
    proc = null
    if (p) {
      for (const fn of upSubs) fn(null)
      p.stop()
      await p.exited
    }
    setState('off')
  })

/** 名单、代理有增删或改了线路：按新配置重新载入，正在传的连接不断。没在跑就起来；代理删光了就停掉 */
export async function applyKernel() {
  const config = await loadConfig()
  if (!config.proxies.length) return stopKernel()
  if (!proc) return startKernel()
  return serial(async () => {
    if (!proc) return
    rt.portErrors.clear()
    const payload = JSON.stringify(await configFor(await loadConfig(), proc.controller))
    await kernelCall(proc.controller, 'PUT', '/configs?force=true', { path: '', payload }, 20_000)
    push()
  })
}

/** 现在不该有连接的组：代理关着、程序关着、没有出路 */
function closedGroups(config: AppProxyConfig) {
  const closed = config.proxies.filter((x) => !x.enabled).map((x) => gateGroup(x.id))
  for (const a of config.programs) {
    const x = proxyOf(config, a.via)
    // 静态 IP 先经过的订阅关了：它自己的连接链里没有订阅的名字，按程序断
    if (!x || !config.on || !a.enabled || closedBy(config, x.id)) closed.push(programGroup(a.id))
  }
  return closed
}

/** 只拨开关：不重新载入配置，几毫秒生效。总开关、程序开关、代理开关都走这里。返回断开了几条连接 */
export const applyGates = () =>
  serial(async () => {
    const p = proc
    if (!p) return 0
    const config = await loadConfig()
    const set = (group: string, target: string) =>
      kernelCall(p.controller, 'PUT', `/proxies/${encodeURIComponent(group)}`, { name: target })
    for (const x of config.proxies) await set(gateGroup(x.id), x.enabled ? realProxy(x.id) : REJECT)
    for (const a of config.programs) {
      const x = proxyOf(config, a.via)
      await set(programGroup(a.id), x && config.on && a.enabled ? gateGroup(x.id) : REJECT)
    }
    // 切换只管新连接，已经连着的要自己断；拨的那一刻可能还有正在建立的，隔一会儿按当时的开关再扫两遍
    for (const ms of [300, 1500])
      setTimeout(() => void loadConfig().then((c) => dropConnections(closedGroups(c))), ms).unref?.()
    return dropConnections(closedGroups(config))
  })

interface Snapshot {
  connections: { id: string; chains: string[] }[] | null
}

/** 断开经过这些组的连接，返回断了几条 */
export async function dropConnections(groups: string[]) {
  if (!groups.length || !proc) return 0
  const s = await kernel<Snapshot>('GET', '/connections').catch(() => null)
  const hit = (s?.connections ?? []).filter((c) => c.chains.some((x) => groups.includes(x)))
  // 正好自己断了的会报错，不用管
  await Promise.all(hit.map((c) => kernel('DELETE', `/connections/${c.id}`).catch(() => {})))
  return hit.length
}

/** 断开一个程序的连接：conn 给了只断那一条，不给就全断。返回断了几条 */
export async function cutProgram(id: string, conn: string) {
  if (!conn) return dropConnections([programGroup(id)])
  if (!/^[\w-]+$/.test(conn)) return 0
  // 刚好自己断了的会报错，结果一样
  await kernel('DELETE', `/connections/${conn}`).catch(() => {})
  return 1
}
