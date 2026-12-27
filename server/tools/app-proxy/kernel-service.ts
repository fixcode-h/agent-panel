/**
 * 正式的内核交给系统服务跑（Windows，装接管组件时一起装的 AgentPanelProxyKernel）：面板关着、电脑刚开机时
 * 名单里的程序照样走代理。面板经命名管道把配置交给它，它换上、加密存一份，下次开机照着起；
 * 日志和开关走内核自己的控制接口。服务那头在 capture/kernel-service-source.ts，管道上的消息两边一起改。
 */
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { connect } from 'node:net'
import path from 'node:path'
import { z } from 'zod'
import { t } from '../../../shared/i18n.ts'
import { writeJsonAtomic } from '../../store.ts'
import { kernelCall, type Controller, type KernelProcess } from './kernel-process.ts'
import { KERNEL_DIR } from './store.ts'

/** 在哪、连不上时怎么说 */
export interface KernelServiceAt {
  pipe: string
  /** 管道连不上：看一眼服务现在什么情况，给一句能照做的 */
  why: () => Promise<string>
}

const Reply = z.object({
  ok: z.boolean(),
  error: z.string(),
  up: z.boolean(),
  hash: z.string(),
  /** 没开起来的本机端口，内核日志里的原话 */
  listen: z.array(z.string()),
})
type Reply = z.infer<typeof Reply>

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))

/** 说一句、等一行回话。换配置最久的一步是等内核起来，二十来秒 */
function once(pipe: string, line: string, timeoutMs: number) {
  return new Promise<Reply>((resolve, reject) => {
    const s = connect(pipe)
    let text = ''
    s.setTimeout(timeoutMs, () => s.destroy(new Error(t('等了 {n} 秒没有回应', { n: Math.round(timeoutMs / 1000) }))))
    s.on('connect', () => s.write(line))
    s.on('data', (d) => {
      text += d.toString('utf8')
      if (!text.endsWith('\n')) return
      s.end()
      try {
        resolve(Reply.parse(JSON.parse(text)))
      } catch (e) {
        reject(e as Error)
      }
    })
    s.on('error', reject)
    s.on('close', () => reject(new Error(t('没说完就断开了'))))
  })
}

async function ask(at: KernelServiceAt, message: object, timeoutMs = 60_000): Promise<Reply> {
  const line = `${JSON.stringify(message)}\n`
  const until = Date.now() + 8000
  for (;;) {
    try {
      return await once(at.pipe, line, timeoutMs)
    } catch (e) {
      const { code } = e as NodeJS.ErrnoException
      // 一次只接一个：正在和上一个说话、刚换到下一个时会短暂连不上
      const busy = code === 'ENOENT' || code === 'EBUSY' || code === 'ECONNREFUSED'
      if (!busy) throw e
      if (Date.now() > until) throw new Error(await at.why())
      await sleep(150)
    }
  }
}

/** 服务、内核报的英文错误换成能看懂的一句；认不出的原样给 */
export function kernelErrorText(e: string) {
  if (PORT_TAKEN.test(e)) return t('它的控制端口没有回应，可能被别的程序占了')
  if (/service is stopping/.test(e)) return t('Windows 正在停它的服务')
  return e
}
const PORT_TAKEN = /control port is not answering/

/** 控制口起不来的错误单独认：换个端口再试一次就好 */
export class ControlPortError extends Error {}

/** 端口固定下来：换了就要重启内核，连着的会断 */
const Ports = z.object({ control: z.number().default(0), checks: z.record(z.string(), z.number()).default({}) })
const PORTS_FILE = path.join(KERNEL_DIR, 'ports.json')
export async function savedPorts() {
  const raw = await readFile(PORTS_FILE, 'utf8').catch(() => '')
  try {
    return Ports.parse(raw ? JSON.parse(raw) : {})
  } catch {
    // 写坏了：重新找一批
    return Ports.parse({})
  }
}
export const savePorts = (control: number, checks: ReadonlyMap<string, number>) =>
  writeJsonAtomic(PORTS_FILE, { control, checks: Object.fromEntries(checks) }, true, 0o600)

/** 配置里用到的节点文件，跟着配置一起交过去：服务读不到面板的数据目录 */
async function subFiles(config: unknown) {
  const files: Record<string, string> = {}
  const ids = Object.keys((config as { 'proxy-providers'?: object })['proxy-providers'] ?? {})
  for (const id of ids)
    files[`${id}.yaml`] = await readFile(path.join(KERNEL_DIR, 'subs', `${id}.yaml`), 'utf8').catch(() => '')
  return files
}

/** 跟着内核的日志；内核没了才结束。日志自己断了、内核还在就接着连 */
async function follow(c: Controller, onLog: (level: string, msg: string) => void, left: () => boolean) {
  const url = `ws://127.0.0.1:${c.port}/logs?level=info&token=${c.secret}`
  const open = () => {
    const s = new WebSocket(url)
    s.onmessage = (e) => {
      try {
        const l = JSON.parse(String(e.data)) as { type: string; payload: string }
        onLog(l.type, l.payload)
      } catch {
        // 坏的一条不影响下一条
      }
    }
    const opened = new Promise<void>((r) => (s.onopen = () => r()))
    const closed = new Promise<void>((r) => (s.onclose = () => r()))
    return { s, opened, closed }
  }
  const alive = () =>
    kernelCall(c, 'GET', '/version', undefined, 2000).then(
      () => true,
      () => false,
    )
  let now = open()
  await Promise.race([now.opened, now.closed])
  const gone = (async () => {
    for (;;) {
      await now.closed
      if (left() || !(await alive())) return
      await sleep(500)
      if (left()) return
      now = open()
    }
  })()
  return { gone, close: () => now.s.close() }
}

/** 停掉服务里的内核，存着的配置也清掉。服务已经不在了（刚卸载）也算停了 */
export const stopInService = (at: KernelServiceAt) =>
  ask(at, { op: 'stop' }).then(
    () => {},
    () => {},
  )

/** 让服务里的内核用上这份配置，并跟着它的日志。已经在用这一份时马上返回，连着的不断 */
export async function attachKernel(o: {
  at: KernelServiceAt
  controller: Controller
  config: unknown
  onLog: (level: string, msg: string) => void
}): Promise<KernelProcess> {
  const { at, controller, onLog } = o
  let left = false
  const load = async (config: unknown, onlyGates = false) => {
    const files = await subFiles(config)
    const body = JSON.stringify(config)
    const hash = createHash('sha256')
      .update(JSON.stringify([body, files]))
      .digest('hex')
    const r = await ask(at, {
      op: 'apply',
      hash,
      config: body,
      files,
      port: controller.port,
      secret: controller.secret,
      reload: !onlyGates,
    })
    if (r.ok) return
    const why = t('代理内核起不来：{why}', { why: kernelErrorText(r.error) })
    throw PORT_TAKEN.test(r.error) ? new ControlPortError(why) : new Error(why)
  }
  await load(o.config)
  const logs = await follow(controller, onLog, () => left)
  // 日志接上之前已经报过的端口问题，补一遍
  for (const msg of (await ask(at, { op: 'status' })).listen) onLog('error', msg)
  let end = () => {}
  const stopped = new Promise<void>((r) => (end = r))
  return {
    controller,
    service: true,
    load,
    stop: () => {
      left = true
      void stopInService(at).then(() => {
        logs.close()
        end()
      })
    },
    exited: Promise.race([logs.gone, stopped]).then(() => ({ why: '' })),
  }
}
