/** 「程序走代理」页面上的操作：改配置，再让内核和接管组件跟上 */
import path from 'node:path'
import { t } from '../../../shared/i18n.ts'
import { registerCliEnv } from '../../../shared/settings.ts'
import { matchPath } from '../../../shared/tools/app-proxy/capture-config.ts'
import { sameExe } from '../../../shared/tools/app-proxy/installed.ts'
import { proxyOf } from '../../../shared/tools/app-proxy/kernel-config.ts'
import type {
  AddPrograms,
  AppProxyConfig,
  ClearRecords,
  PatchAppProxy,
  PatchProgram,
  PatchProxy,
  StaticDraft,
} from '../../../shared/tools/app-proxy/schema.ts'
import { usersOf } from '../../../shared/tools/app-proxy/status.ts'
import { log } from '../../log.ts'
import { ENV_PROXY, detectProxies } from '../../net.ts'
import { openBrowser, revealDir, revealItem } from '../../open.ts'
import { appExists, capturedCliEnv, cliOfExe, realExe, refreshCapturedClis } from './apps.ts'
import type { StepDef } from '../step-job.ts'
import { captureEngine } from './capture/index.ts'
import { lookFiles } from './files.ts'
import { checkProxy, onTick, recheckSoon, testNode, testNodes } from './health.ts'
import { portFree } from './kernel-process.ts'
import { applyGates, applyKernel, cutProgram } from './kernel.ts'
import { clearPast, forgetProgram, watched } from './live.ts'
import { probeStatic } from './probe.ts'
import { clearEvents, currentJob, note, proxyRt, push, rt, runJob, step } from './state.ts'
import {
  configNotice,
  dropSubFile,
  loadConfig,
  newId,
  passwordKey,
  patchConfig,
  putSecret,
  secret,
  subUrlKey,
} from './store.ts'
import { addSub, updateDueSubs, updateSub } from './subs.ts'

/** 名单里的程序从这个端口开始一人一个：固定下来，面板重启后接管组件不用跟着改 */
const FIRST_PORT = 17900

// —— 接管组件 ——

export async function refreshCapture() {
  const e = captureEngine()
  if (e) rt.capture = await e.status()
  await refreshCapturedClis(rt.capture.state === 'running')
  push()
}

const otherPorts = (c: AppProxyConfig) =>
  c.blockOthers ? rt.localProxies.map((x) => Number(x.split(':').at(-1))).filter((n) => n > 0) : []

async function applyCapture() {
  const c = await loadConfig()
  // 配置坏了读成空名单：不能把空的交给接管组件，那样原来名单里的程序会悄悄直连。重新设置过再接管
  if (configNotice()) return refreshCapture()
  await captureEngine()?.apply(c, otherPorts(c))
  await refreshCapture()
}

// 模块状态：会话，上次找别的代理软件的时间
let lookedAt = 0
/** 电脑上开着哪些别的代理（系统代理、Clash / v2rayN 的常见端口）：名单里的程序连它就绕开了这里 */
export async function lookLocalProxies(maxAge = 0) {
  if (Date.now() - lookedAt < maxAge) return
  lookedAt = Date.now()
  const env = ENV_PROXY.map((k) => process.env[k] ?? '').filter((v) => /^https?:\/\/(127\.|localhost)/.test(v))
  const found = await detectProxies()
  const hosts = (urls: string[]) => {
    const all = urls.filter((x) => URL.canParse(x)).map((x) => new URL(x))
    return [...new Set(all.map((u) => `${u.hostname}:${u.port || '80'}`))].sort()
  }
  const next = hosts([...found.map((p) => p.url), ...env])
  const pointed = hosts([...found.filter((p) => p.source === 'system').map((p) => p.url), ...env])
  if (pointed.join() !== rt.pointed.join()) {
    rt.pointed = pointed
    push()
  }
  if (next.join() === rt.localProxies.join()) return
  rt.localProxies = next
  await applyCapture()
}

/** 装、卸都一样：做完（没做成也是）先看一眼组件现在的状态再收尾，页面不会先冒出旧的状态 */
function runSetup(kind: 'install' | 'uninstall', steps: StepDef[], work: (signal: AbortSignal) => Promise<void>) {
  runJob(kind, steps, async (signal) => {
    try {
      await work(signal)
    } finally {
      await refreshCapture().catch((e: Error) => log.warn('app-proxy', '查组件状态出错', { error: e.message }))
    }
  })
}

export function install() {
  const e = captureEngine()
  if (!e) throw new Error(t('现在只支持 Windows'))
  runSetup('install', e.installSteps(), async (signal) => {
    await e.install(step, signal)
    await applyKernel()
    await applyCapture()
  })
}

export function uninstall() {
  const e = captureEngine()
  if (!e) throw new Error(t('现在只支持 Windows'))
  runSetup('uninstall', e.uninstallSteps(), async () => {
    await e.uninstall(step)
    // 跑内核的服务没了：改由面板自己起，页面上照样看得到线路通不通
    await applyKernel()
  })
}

// —— 总开关、统一出口 ——

const nameOf = (c: AppProxyConfig, id: string) => c.proxies.find((p) => p.id === id)?.name ?? ''

export async function patchMain(p: PatchAppProxy) {
  const old = await loadConfig()
  if (p.exit && !old.proxies.some((x) => x.id === p.exit)) throw new Error(t('这个代理已经删掉了'))
  const c = await patchConfig((x) => void Object.assign(x, p))
  if (p.on !== undefined && p.on !== old.on)
    note(
      p.on ? 'ok' : 'idle',
      p.on ? t('打开总开关') : t('关掉总开关，名单里的程序暂停联网'),
      c.programs.map((a) => a.id),
    )
  if (p.exit !== undefined && p.exit !== old.exit) {
    note(
      'idle',
      t('统一出口换成「{name}」', { name: nameOf(c, p.exit) }),
      c.programs.filter((a) => !a.via).map((a) => a.id),
    )
    await applyKernel()
    recheckSoon()
  }
  await applyGates()
  if (p.blockOthers !== undefined || p.exit !== undefined) await applyCapture()
  push()
}

// —— 程序 ——

async function nextPort(used: number[]) {
  for (let p = FIRST_PORT; p < FIRST_PORT + 1000; p++) if (!used.includes(p) && (await portFree(p))) return p
  throw new Error(t('本机端口 {from} 往后都被占了', { from: FIRST_PORT }))
}

/** 核对一个程序文件，返回系统认它用的真实路径；不能加的抛出原因 */
function usableExe(input: string) {
  const file = input.trim().replace(/^"+|"+$/g, '')
  if (process.platform === 'win32' && !/^[a-z]:\\.+\.exe$/i.test(file))
    throw new Error(t('「{file}」不是一个 .exe 程序的完整路径', { file }))
  if (!appExists(file)) throw new Error(t('找不到「{file}」', { file }))
  const exe = realExe(file)
  if (sameExe(exe, process.execPath))
    throw new Error(t('面板自己也跑在这个 node.exe 里，加进去会把面板也带进代理，不能加'))
  return exe
}

export async function addPrograms(o: AddPrograms) {
  const old = await loadConfig()
  if (o.via && !old.proxies.some((p) => p.id === o.via)) throw new Error(t('这个代理已经删掉了'))
  const used = old.programs.map((p) => p.port)
  const add: AppProxyConfig['programs'] = []
  for (const x of o.items) {
    const exe = usableExe(x.exe)
    if ([...old.programs, ...add].some((p) => sameExe(p.exe, exe))) continue
    const port = await nextPort(used)
    used.push(port)
    add.push({
      id: newId(),
      name: x.name,
      exe,
      cli: x.cli || (await cliOfExe(exe)),
      enabled: true,
      children: true,
      via: o.via,
      port,
      addedAt: Date.now(),
    })
  }
  if (!add.length) throw new Error(t('选的程序都已经在名单里了'))
  const c = await patchConfig((x) => void x.programs.push(...add))
  // 内核先听好端口，再让接管组件把连接送过来
  await applyKernel()
  await applyCapture()
  for (const a of add) {
    const p = proxyOf(c, a.via)
    note('ok', p ? t('加进名单，走「{name}」', { name: p.name }) : t('加进名单，加了代理就能上网'), [a.id])
    log.info('app-proxy', '加了程序', { exe: path.basename(a.exe), port: a.port })
  }
  lookFilesSoon()
}

export async function patchProgram(id: string, p: PatchProgram) {
  const old = await loadConfig()
  const was = old.programs.find((a) => a.id === id)
  if (!was) throw new Error(t('这个程序已经不在名单里了'))
  if (p.via && !old.proxies.some((x) => x.id === p.via)) throw new Error(t('这个代理已经删掉了'))
  const exe = p.exe === undefined ? was.exe : usableExe(p.exe)
  const moved = !sameExe(exe, was.exe)
  if (moved && old.programs.some((a) => a.id !== id && sameExe(a.exe, exe)))
    throw new Error(t('这个程序已经在名单里了'))
  const next = { ...p, exe, ...(moved ? { cli: await cliOfExe(exe) } : {}) }
  const c = await patchConfig((x) => void Object.assign(x.programs.find((a) => a.id === id) ?? {}, next))
  if (moved) note('idle', t('换成「{file}」', { file: exe }), [id])
  if (p.enabled !== undefined && p.enabled !== was.enabled)
    note(p.enabled ? 'ok' : 'idle', p.enabled ? t('打开开关，走代理') : t('关掉开关，暂停联网'), [id])
  if (p.via !== undefined && p.via !== was.via) {
    note('idle', t('改走「{name}」', { name: nameOf(c, p.via || c.exit) }), [id])
    await applyKernel()
  }
  // 换了线路也要断掉旧连接：旧连接还从原来的代理出去
  await applyGates()
  // 换线路也要：新线路转不转 UDP 可能不一样
  if (moved || p.children !== undefined || p.udp !== undefined || p.via !== undefined) await applyCapture()
  if (moved || p.children !== undefined) lookFilesSoon()
  push()
}

/** 断开它现在的连接：程序自己会重连，换了线路、怀疑还有旧连接时用 */
export async function cut(id: string, conn: string) {
  const n = await cutProgram(id, conn)
  if (!conn) note('idle', n ? t('断开了 {n} 条连接', { n }) : t('现在没有连接'), [id])
}

export async function revealProgram(id: string) {
  const a = (await loadConfig()).programs.find((x) => x.id === id)
  if (!a) throw new Error(t('这个程序已经不在名单里了'))
  if (!appExists(a.exe)) throw new Error(t('找不到「{file}」', { file: a.exe }))
  await revealItem(a.exe)
}

/** 同名的程序不用管：换了版本号的也算同一个 */
export async function ignoreStrays(exes: string[]) {
  await patchConfig((c) => void (c.ignored = [...new Set([...c.ignored, ...exes.map(matchPath)])].slice(-200)))
  await lookFiles()
}

export async function clearRecords(o: ClearRecords) {
  if (o.what === 'events') await clearEvents(o.id)
  else clearPast(o.id, o.what)
}

/** 打开 Windows 设置里「代理」那一页：系统代理要用户自己关，别的程序可能正用着 */
export function openProxySettings() {
  if (process.platform !== 'win32') throw new Error(t('现在只支持 Windows'))
  openBrowser('ms-settings:network-proxy')
}

export async function openLogs() {
  const dir = captureEngine()?.logDir
  if (!dir) throw new Error(t('接管组件还没有日志'))
  await revealDir(dir)
}

/** 名单变了：重新看一遍程序文件；要起 PowerShell，不让点的人等 */
const lookFilesSoon = () =>
  void lookFiles().catch((e: Error) => log.warn('app-proxy', '查程序文件出错', { error: e.message }))

/** 移出名单：恢复直接上网 */
export async function removeProgram(id: string) {
  await patchConfig((c) => {
    c.programs = c.programs.filter((a) => a.id !== id)
  })
  // 反过来：先不接管它，再关内核的端口
  await applyCapture()
  await applyKernel()
  forgetProgram(id)
  rt.files.delete(id)
  push()
}

// —— 代理 ——

async function busy<T>(id: string, fn: () => Promise<T>) {
  rt.busy.add(id)
  push()
  try {
    return await fn()
  } finally {
    rt.busy.delete(id)
    push()
  }
}

export async function createSub(url: string, name: string) {
  const id = await addSub(url, name)
  await applyKernel()
  recheckSoon()
  note('ok', t('加了订阅'), [id])
}

export const probe = async (d: StaticDraft, id = '') =>
  probeStatic(d, d.password || (id ? await secret(passwordKey(id)) : ''), await loadConfig())

export async function createStatic(d: StaticDraft) {
  const old = await loadConfig()
  if (d.through && !old.proxies.some((p) => p.id === d.through && p.kind === 'sub'))
    throw new Error(t('先经过的订阅已经删掉了'))
  // 协议没认出来（没检测，或检测没通）：先按最常见的 SOCKS5
  const id = newId()
  const base = d.name || t('静态 IP')
  // 一个国家买了好几个时名字会一样，后加的带上地址才分得清
  const name = old.proxies.some((p) => p.name === base) ? `${base} · ${d.host}`.slice(0, 60) : base
  await putSecret(passwordKey(id), d.password)
  const c = await patchConfig((x) => {
    x.proxies.push({
      kind: 'static',
      id,
      name,
      enabled: true,
      host: d.host,
      port: d.port,
      user: d.user,
      protocol: d.protocol || 'socks5',
      through: d.through,
      udp: '',
    })
    if (d.exit || !x.exit) x.exit = id
    for (const a of x.programs) if (d.programs.includes(a.id)) a.via = id
  })
  note('ok', t('加了静态 IP'), [id])
  if (d.programs.length) note('idle', t('改走「{name}」', { name }), d.programs)
  if (c.exit === id && old.exit !== id)
    note(
      'idle',
      t('统一出口换成「{name}」', { name: nameOf(c, id) }),
      c.programs.filter((a) => !a.via).map((a) => a.id),
    )
  await applyKernel()
  await applyGates()
  recheckSoon()
}

export async function patchProxy(id: string, p: PatchProxy) {
  const was = (await loadConfig()).proxies.find((x) => x.id === id)
  if (!was) throw new Error(t('这个代理已经删掉了'))
  const { password, url, ...rest } = p
  if (url && was.kind === 'sub') await busy(id, () => updateSub(id, url))
  if (password !== undefined && was.kind === 'static') await putSecret(passwordKey(id), password)
  const c = await patchConfig((x) => void Object.assign(x.proxies.find((y) => y.id === id) ?? {}, rest))
  if (p.enabled !== undefined && p.enabled !== was.enabled) {
    const n = usersOf(c, id).length
    note(
      p.enabled ? 'ok' : 'idle',
      p.enabled ? t('打开代理') : n ? t('关掉代理，走它的 {n} 个程序暂停联网', { n }) : t('关掉代理'),
      [id, ...usersOf(c, id).map((a) => a.id)],
    )
    if (!p.enabled) Object.assign(proxyRt(id), { state: 'checking', since: Date.now(), checks: [] })
  }
  // 只拨开关不重新载入；改了线路、账号这些才要
  const reload = Object.keys(p).some((k) => k !== 'enabled' && k !== 'name')
  if (reload) {
    // 出口跟着变了，旧的不能再显示
    proxyRt(id).exit = null
    proxyRt(id).udp.at = 0
    await applyKernel()
  }
  await applyGates()
  if (reload || p.enabled) recheckSoon()
  push()
}

/** 删掉代理：走它的程序没有出路，保持断网，不悄悄换到别的代理 */
export async function removeProxy(id: string) {
  const old = await loadConfig()
  const c = await patchConfig((x) => {
    x.proxies = x.proxies.filter((p) => p.id !== id)
    if (x.exit === id) x.exit = ''
  })
  const users = usersOf(old, id).map((a) => a.id)
  if (users.length) note('err', t('「{name}」删掉了，走它的程序要换一条线路', { name: nameOf(old, id) }), users)
  await putSecret(subUrlKey(id), '')
  await putSecret(passwordKey(id), '')
  rt.proxies.delete(id)
  rt.delays.delete(id)
  await applyKernel()
  await dropSubFile(id)
  if (c.proxies.length) recheckSoon()
  push()
}

/** 重新检测：订阅把节点全测一遍，出口 IP 也重新核对；node 给了只测那一个 */
export const checkNow = (id: string, node = '') =>
  busy(id, async () => {
    if (node) return testNode(id, node)
    const p = (await loadConfig()).proxies.find((x) => x.id === id)
    if (p?.kind === 'sub') await testNodes(id)
    if (p?.kind === 'static' && p.through) await checkProxy(p.through)
    await checkProxy(id, true)
  })

export const refreshSub = (id: string) =>
  busy(id, async () => {
    const n = await updateSub(id)
    note('ok', t('订阅更新了，{n} 个节点', { n }), [id])
    await applyKernel()
    recheckSoon()
  })

// —— 启动 ——

/** 面板启动时：名单里有东西就把内核起起来，接管组件本来就跟着 Windows 在跑 */
export async function autoStartAppProxy() {
  registerCliEnv(capturedCliEnv)
  const e = captureEngine()
  if (!e) return
  e.watch(() => void refreshCapture())
  // 线路转不转 UDP 是测出来的：测完把名单换成现在该有的，没变就什么都不做
  onTick(() => (currentJob()?.running ? refreshCapture() : applyCapture()))
  onTick(async () => {
    // 正看着页面时勤一点：照提示关掉系统代理后，提醒要跟着收掉
    await lookLocalProxies(watched() ? 30_000 : 10 * 60_000)
    if (watched()) await lookFiles(5 * 60_000)
    if (await updateDueSubs()) await applyKernel()
  })
  try {
    const c = await loadConfig()
    if (!c.programs.length && !c.proxies.length) return
    await applyKernel()
    await applyCapture()
    await lookLocalProxies()
  } catch (err) {
    log.warn('app-proxy', '启动时没接上', { error: (err as Error).message })
    await refreshCapture()
  }
}
