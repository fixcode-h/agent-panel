/**
 * 起一个 mihomo 进程并连上它的控制接口：检测用的临时内核（probe.ts），以及没装接管组件时的正式内核（kernel.ts）。
 * 装了接管组件的，正式内核由系统服务跑（kernel-service.ts）。
 * 配置从标准输入交过去、更新也走控制接口，不落盘：里面有静态 IP 的密码。
 */
import { randomBytes } from 'node:crypto'
import { mkdir } from 'node:fs/promises'
import { createServer } from 'node:net'
import { t } from '../../../shared/i18n.ts'
import { childEnv, runProcess } from '../../exec/process.ts'
import { KERNEL_DIR } from './store.ts'

/** 找一个空着的本机端口；want 给了就先试它 */
export function freePort(want = 0): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = createServer()
    s.once('error', (e) => (want ? resolve(freePort()) : reject(e)))
    s.listen(want, '127.0.0.1', () => {
      const a = s.address()
      s.close(() => resolve(typeof a === 'object' && a ? a.port : 0))
    })
  })
}

export const portFree = async (port: number) => (await freePort(port)) === port

export interface Controller {
  port: number
  secret: string
}
export const newController = async (): Promise<Controller> => ({
  port: await freePort(),
  secret: randomBytes(16).toString('hex'),
})

/** 调控制接口。它只听本机，不走 netFetch（那会带上代理设置） */
export async function kernelCall<T>(
  c: Controller,
  method: string,
  url: string,
  body?: unknown,
  timeoutMs = 10_000,
): Promise<T> {
  const r = await fetch(`http://127.0.0.1:${c.port}${url}`, {
    method,
    headers: { Authorization: `Bearer ${c.secret}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(timeoutMs),
  })
  const text = await r.text()
  if (!r.ok) {
    let msg = text
    try {
      msg = (JSON.parse(text) as { message?: string }).message ?? text
    } catch {
      // 不是 JSON 就用原文
    }
    throw new Error(msg || `HTTP ${r.status}`)
  }
  return (text ? JSON.parse(text) : undefined) as T
}

/** 日志行里的正文：time="…" level=info msg="…"，正文是带转义的字符串 */
export function logMessage(line: string): { level: string; msg: string } | null {
  const m = /level=(\w+) msg=("(?:[^"\\]|\\.)*"|\S+)/.exec(line)
  if (!m) return null
  try {
    return { level: m[1]!, msg: m[2]!.startsWith('"') ? (JSON.parse(m[2]!) as string) : m[2]! }
  } catch {
    // Go 的转义和 JSON 不完全一样（\x1b 这类）：原样给
    return { level: m[1]!, msg: m[2]!.slice(1, -1) }
  }
}

export interface KernelProcess {
  controller: Controller
  /** 由系统服务跑着：面板关了它还在 */
  service: boolean
  /**
   * 换成新配置，连着的不断。onlyGates：开关已经在内核里拨好了，只要记下来，
   * 内核自己重启（电脑重启）后还是这个样子
   */
  load: (config: unknown, onlyGates?: boolean) => Promise<void>
  stop: () => void
  /** 内核没了（自己退出、被停掉）；why 是它报的原因，没有是空串 */
  exited: Promise<{ why: string }>
}

/** 按新配置重新载入 */
export const reloadKernel = (c: Controller, config: unknown) =>
  kernelCall<void>(c, 'PUT', '/configs?force=true', { path: '', payload: JSON.stringify(config) }, 20_000)

/** 起进程，等到控制接口能用才返回；起不来时抛出内核自己报的原因 */
export async function spawnKernel(o: {
  bin: string
  controller: Controller
  config: unknown
  onLog: (level: string, msg: string) => void
}): Promise<KernelProcess> {
  await mkdir(KERNEL_DIR, { recursive: true, mode: 0o700 })
  const ac = new AbortController()
  let fatal = ''
  let gone = false
  const exited = runProcess({
    command: o.bin,
    args: ['-d', KERNEL_DIR, '-f', '-'],
    cwd: KERNEL_DIR,
    // 内核自己不能再走别的代理
    env: childEnv(['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY'].map((key) => ({ key, value: '' }))),
    stdin: JSON.stringify(o.config),
    signal: ac.signal,
    onLine: (line) => {
      const l = logMessage(line)
      if (!l) return
      if (l.level === 'fatal' || l.level === 'error') fatal = l.msg
      o.onLog(l.level, l.msg)
    },
  }).then((r) => {
    gone = true
    return r
  })
  const until = Date.now() + 15_000
  while (!gone && Date.now() < until) {
    const up = await kernelCall(o.controller, 'GET', '/version', undefined, 1000).then(
      () => true,
      () => false,
    )
    if (up)
      return {
        controller: o.controller,
        service: false,
        // 面板重启时会按当时的开关重新起，不用另外记
        load: async (config, onlyGates) => {
          if (!onlyGates) await reloadKernel(o.controller, config)
        },
        stop: () => ac.abort(),
        exited: exited.then((x) => ({ why: x.spawnError || x.stderr.trim().slice(-300) || `exit ${x.code}` })),
      }
    await new Promise((r) => setTimeout(r, 80))
  }
  ac.abort()
  const r = await exited
  const why = fatal || r.spawnError || r.stderr.trim().split('\n').pop() || t('15 秒内没有起来')
  throw new Error(t('代理内核起不来：{why}', { why }))
}
