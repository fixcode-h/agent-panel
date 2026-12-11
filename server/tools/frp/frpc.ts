/**
 * 本机 frpc：只由面板管理（用户 2026-12-11 定，不做开机自启）——面板起它、面板退出它跟着停
 * （runProcess 登记的进程在面板退出时统一结束）。意外退出按退避自动重启；令牌不对、被安全软件拦这类重启也没用的不重启。
 *
 * 令牌不落盘：frpc.toml 里写的是环境变量模板，启动时经环境变量传进去。
 */
import { existsSync } from 'node:fs'
import { mkdir } from 'node:fs/promises'
import path from 'node:path'
import { t } from '../../../shared/i18n.ts'
import {
  TOKEN_ENV,
  configError,
  frpcConfig,
  frpcEvent,
  frpcHint,
  frpcLine,
  frpcMappingOf,
} from '../../../shared/tools/frp/config.ts'
import { childEnv, runProcess } from '../../exec/process.ts'
import { log } from '../../log.ts'
import { writeTextAtomic } from '../../store.ts'
import { BIN_DIR, ensureBinary } from './packages.ts'
import { frpc, push } from './state.ts'
import { FRP_DIR, ensureToken, loadConfig } from './store.ts'

const CONFIG_FILE = path.join(FRP_DIR, 'frpc.toml')
const BACKOFF = [2000, 5000, 10_000, 30_000]

// 模块状态：会话，正在跑的 frpc 的停止开关；面板退出时进程由 killAllProcesses 统一结束
let abort: AbortController | null = null
// 模块状态：会话，连续意外退出的次数，连上后清零
let crashes = 0
// 模块状态：会话，等着自动重启的定时器
let retryTimer: NodeJS.Timeout | undefined
// 模块状态：排队，连点「启动」「同步」时不会同时起两个 frpc
let queue: Promise<unknown> = Promise.resolve()

const addLog = (line: string) => {
  frpc.log.push(line)
  if (frpc.log.length > 200) frpc.log.splice(0, frpc.log.length - 200)
}

function setState(state: typeof frpc.state, error = '') {
  if (frpc.state !== state) frpc.since = Date.now()
  frpc.state = state
  frpc.error = error
  push()
}

async function stopNow() {
  clearTimeout(retryTimer)
  retryTimer = undefined
  const a = abort
  abort = null
  a?.abort()
}

/** frpc 是不是被安全软件拦了：程序文件没了，或者一启动就没有任何输出地退出 */
function quarantineHint(bin: string, silent: boolean) {
  if (existsSync(bin) && !silent) return ''
  return t(
    'frpc 被安全软件拦截或隔离了（frp 是开源的内网穿透工具，常被电脑管家、360、Windows 安全中心误报）。请在隔离区恢复它，并把 {dir} 加进信任区，然后点「启动」；文件已经被删时会自动重新下载。',
    { dir: BIN_DIR },
  )
}

async function startNow() {
  await stopNow()
  const c = await loadConfig()
  const err = configError(c)
  if (err) return setState('error', err)
  if (!c.deployed.version) return setState('error', t('还没部署 frps 到服务器：先在「云服务器」里点「部署」'))
  setState('starting')
  frpc.mappings = {}
  let bin: string
  try {
    bin = await ensureBinary('frpc', process.platform, process.arch, {
      onPercent: () => {},
      onSource: (label) => addLog(t('下载 frpc：{source}', { source: label })),
    })
  } catch (e) {
    return setState('error', t('下载 frpc 失败：{msg}', { msg: (e as Error).message }))
  }
  await mkdir(FRP_DIR, { recursive: true })
  await writeTextAtomic(CONFIG_FILE, frpcConfig(c), 0o600)
  const token = await ensureToken()
  const ac = new AbortController()
  abort = ac
  let output = false
  let fatal = ''
  log.info('frp', '启动 frpc', { server: c.host, mappings: c.mappings.filter((m) => m.enabled).length })
  const onLine = (raw: string) => {
    if (abort !== ac || !raw.trim()) return
    output = true
    const line = frpcLine(raw)
    addLog(line)
    const ev = frpcEvent(raw)
    const id = frpcMappingOf(raw)
    if (id && (ev === 'ok' || ev === 'port' || ev === 'local')) {
      frpc.mappings[id] = { ok: ev === 'ok', error: ev === 'ok' ? '' : line }
      if (ev === 'ok') {
        crashes = 0
        setState('running')
      } else push()
      return
    }
    if (ev === 'login') {
      crashes = 0
      setState('running')
    } else if (ev === 'auth') {
      fatal = frpcHint(ev, c, line)
      setState('error', fatal)
    } else if (ev && ev !== 'local') setState('starting', frpcHint(ev, c, line))
    else push(false)
  }
  void runProcess({
    command: bin,
    args: ['-c', CONFIG_FILE],
    cwd: FRP_DIR,
    env: childEnv([{ key: TOKEN_ENV, value: token }]),
    signal: ac.signal,
    onLine,
    onStderr: (text) => text.split('\n').forEach(onLine),
  }).then((r) => {
    if (abort !== ac) return
    abort = null
    if (r.killed === 'stopped') return
    const q = quarantineHint(bin, !output)
    const why =
      fatal ||
      q ||
      t('frpc 已退出（{reason}）', { reason: r.spawnError || r.stderr.trim().split('\n').pop() || String(r.code) })
    log.warn('frp', 'frpc 已退出', { code: r.code, error: why })
    setState('error', why)
    // 令牌不对、被拦截的重启也没用，等用户处理
    if (fatal || q) return
    const wait = BACKOFF[Math.min(crashes++, BACKOFF.length - 1)]
    retryTimer = setTimeout(() => void restartFrpc(), wait)
    retryTimer.unref?.()
  })
}

function serial(fn: () => Promise<unknown>) {
  const p = queue.then(fn, fn)
  queue = p.catch(() => {})
  return p
}

/** 按当前配置（重新）起 frpc */
export const restartFrpc = () => serial(startNow)

export const stopFrpc = () =>
  serial(async () => {
    crashes = 0
    await stopNow()
    frpc.mappings = {}
    setState('off')
  })

/** 面板启动时：开着「面板打开时自动连」并且部署过就连上 */
export async function autoStartFrpc() {
  const c = await loadConfig().catch(() => null)
  if (!c?.autoConnect || !c.deployed.version || !c.host) return
  void restartFrpc()
}

export const frpcRunning = () => !!abort
