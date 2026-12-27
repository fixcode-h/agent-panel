/**
 * 假的「代理内核系统服务」：和 Windows 上那个（server/tools/app-proxy/capture/kernel-service-source.ts）说一样的话、
 * 跑真的内核，用来在 Linux 上核对面板这头：接上、换配置、拨开关、它自己重启后对不对。
 * 服务自己的行为（账号、加密、开机启动）由 check-windows.mjs 在真机上查。
 */
import { spawn } from 'node:child_process'
import { mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import path from 'node:path'

export async function startKernelService({ bin, dir }) {
  mkdirSync(path.join(dir, 'subs'), { recursive: true })
  const pipe = path.join(dir, 'pipe')
  let saved = null
  let proc = null
  let listen = []
  let lastError = ''
  const log = []

  const api = (s, method, url, body) =>
    fetch(`http://127.0.0.1:${s.port}${url}`, {
      method,
      headers: { authorization: `Bearer ${s.secret}` },
      body: body && JSON.stringify(body),
      signal: AbortSignal.timeout(5000),
    }).then(async (r) => {
      if (!r.ok) throw new Error(await r.text())
    })
  const up = (s) =>
    api(s, 'GET', '/version').then(
      () => true,
      () => false,
    )
  const kill = async () => {
    const p = proc
    proc = null
    if (!p || p.exitCode !== null) return
    p.kill('SIGKILL')
    await new Promise((r) => p.once('close', r))
  }
  async function launch(s) {
    listen = []
    lastError = ''
    const p = spawn(bin, ['-d', dir, '-f', '-'], { stdio: ['pipe', 'pipe', 'ignore'] })
    proc = p
    let gone = false
    p.on('close', () => (gone = true))
    p.stdout.on('data', (d) => {
      for (const l of d.toString().split('\n')) {
        const m = /level=(error|fatal) msg="?(.*?)"?$/.exec(l)
        if (!m) continue
        lastError = m[2]
        if (m[2].startsWith('Listener ')) listen.push(m[2])
      }
    })
    p.stdin.end(s.config)
    log.push('start')
    for (const end = Date.now() + 10_000; !(await up(s));) {
      if (gone) throw new Error(lastError || 'kernel exited')
      if (Date.now() > end) throw new Error('control port is not answering')
      await new Promise((r) => setTimeout(r, 50))
    }
  }

  async function apply(q) {
    const alive = proc && saved && (await up(saved))
    if (alive && saved.hash === q.hash) return
    for (const [name, body] of Object.entries(q.files)) writeFileSync(path.join(dir, 'subs', name), body)
    if (alive && saved.port === q.port && saved.secret === q.secret) {
      log.push(q.reload ? 'reload' : 'save')
      if (q.reload) await api(q, 'PUT', '/configs?force=true', { path: '', payload: q.config })
    } else {
      await kill()
      await launch(q)
    }
    saved = q
    for (const f of readdirSync(path.join(dir, 'subs'))) if (!q.files[f]) rmSync(path.join(dir, 'subs', f))
  }
  async function answer(q) {
    let error = ''
    try {
      if (q.op === 'apply') await apply(q)
      else if (q.op === 'stop') {
        saved = null
        await kill()
      }
    } catch (e) {
      error = e.message
    }
    return { ok: !error, error, up: !!proc, hash: saved?.hash ?? '', listen }
  }

  let queue = Promise.resolve()
  const server = createServer((c) => {
    let text = ''
    c.on('error', () => {})
    c.on('data', (d) => {
      text += d
      if (!text.endsWith('\n')) return
      const q = JSON.parse(text)
      queue = queue.then(async () => c.write(`${JSON.stringify(await answer(q))}\n`))
    })
  })
  await new Promise((r) => server.listen(pipe, r))
  return {
    pipe,
    /** start 起了内核，reload 重新载入，save 只存不动 */
    log,
    saved: () => saved,
    /** 像重启电脑：照存着的那份重新起 */
    restart: async () => {
      await kill()
      await launch(saved)
    },
    close: async () => {
      server.close()
      await kill()
    },
  }
}
