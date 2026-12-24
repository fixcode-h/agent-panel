/**
 * 找到正在跑的面板（ADR 0114）：读挂载目录里的 entry.json 和凭据，先核对对面真是面板，再把凭据给它。
 * 转接程序、钩子程序用；只用 Node 自带模块，Node 18 能跑
 */
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { readFileSync } from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { isRestarting, MOUNT_FILES, parseEntry, parseKey } from '../../../shared/external/files.ts'
import type { EntryFile, FileRead, KeyFile } from '../../../shared/external/files.ts'
import { EXTERNAL_PATHS } from '../../../shared/external/protocol.ts'

export type Found =
  | { key: KeyFile; entry: EntryFile }
  /** off 没开；newer 文件是更新的面板写的；unmounted 凭据没了（已经卸下） */
  | { down: 'off' | 'newer' | 'unmounted' }

const HELLO_MS = 5000

const pause = (ms: number) => void Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)

/** 读不到是 undefined。Windows 上正好赶上面板改名换文件会报占用，不能当成「没有」，隔一下再读 */
export function readText(file: string): string | undefined {
  for (let i = 0; ; i++) {
    try {
      return readFileSync(file, 'utf8')
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT' || i >= 3) return undefined
      pause(30)
    }
  }
}

export const readEntry = (dir: string): FileRead<EntryFile> => parseEntry(readText(path.join(dir, MOUNT_FILES.entry)))
export const readKey = (dir: string, cli: string): FileRead<KeyFile> =>
  parseKey(readText(path.join(dir, MOUNT_FILES.keys, `${cli}.json`)))

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM' // 在跑，只是不归这个用户管
  }
}

/**
 * 问端口上的是不是面板：ok 是；refused 没人听；silent 有人听但没答上来（正在退出、卡住了）；
 * wrong 是别的程序占了端口。凭据本身不发出去，只发随机数，让它用凭据算一个证明回来
 */
function hello(port: number, key: KeyFile, ms: number): Promise<'ok' | 'refused' | 'silent' | 'wrong'> {
  const nonce = randomBytes(16).toString('base64url')
  const want = createHmac('sha256', key.key).update(nonce).digest('base64url')
  const body = JSON.stringify({ id: key.id, nonce })
  return new Promise((resolve) => {
    let connected = false
    const req = http.request(
      {
        host: '127.0.0.1',
        port,
        path: EXTERNAL_PATHS.hello,
        method: 'POST',
        agent: false,
        headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) },
      },
      (res) => {
        let text = ''
        res.setEncoding('utf8')
        res.on('data', (d: string) => {
          text += d
          if (text.length > 10_000) req.destroy() // 证明只有几十个字：这不是面板
        })
        res.on('close', () => {
          let proof: unknown
          try {
            proof = JSON.parse(text).proof
          } catch {
            // 不是 JSON：别的程序在这个端口上
          }
          const got = Buffer.from(typeof proof === 'string' ? proof : '')
          resolve(got.length === want.length && timingSafeEqual(got, Buffer.from(want)) ? 'ok' : 'wrong')
        })
      },
    )
    req.on('socket', (s) => s.once('connect', () => (connected = true)))
    req.on('error', () => resolve(connected ? 'silent' : 'refused'))
    req.setTimeout(ms, () => {
      resolve('silent')
      req.destroy()
    })
    req.end(body)
  })
}

export interface FindPanelOptions {
  /** 挂载目录 */
  dir: string
  cli: string
  /** 面板正在重启、或者进程在但还连不上时最多等多久；0 就只看一眼 */
  waitMs: number
  /** 对面多久没答就当没开；不写 5 秒 */
  helloMs?: number
  /** 等到 entry.json 有动静，或者过了这么多毫秒 */
  nudge: (ms: number) => Promise<void>
}

export async function findPanel(o: FindPanelOptions): Promise<Found> {
  const until = performance.now() + o.waitMs
  for (;;) {
    const key = readKey(o.dir, o.cli)
    const entry = readEntry(o.dir)
    if (key === 'newer' || entry === 'newer') return { down: 'newer' }
    if (!key) return { down: 'unmounted' }
    if (!entry) return { down: 'off' }
    const left = until - performance.now()
    const restarting = isRestarting(entry)
    // 正在重启时旧的那个可能还应着，但随时会退：这时交给它的事会做到一半。等到头了还是它，那就是没重启成，照常用
    if (!restarting || left <= 0) {
      const h = await hello(entry.port, key, o.helloMs ?? HELLO_MS)
      if (h === 'ok') return { key, entry }
      if (h === 'wrong') return { down: 'off' }
    }
    if (left <= 0 || !(restarting || alive(entry.pid))) return { down: 'off' }
    await o.nudge(Math.min(500, left))
  }
}
