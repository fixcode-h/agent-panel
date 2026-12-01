// 面板自己下载原生版（server/cli/native-release.ts）：平台判断、下载校验后运行 setup、连不上抛 ReleaseUnreachable、能取消
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import test from 'node:test'

const { installRelease, releasePlatform, ReleaseUnreachable } = await import('./native-release.ts')

const BASE = 'https://downloads.example.test/releases'
const script = '#!/bin/sh\necho "setup $@"\n'
const sum = createHash('sha256').update(script).digest('hex')

/** 假的下载站：latest、manifest、可执行文件；下载请求按次数记下来 */
function site(o: { checksum?: string; down?: boolean; hang?: boolean } = {}) {
  const hits: string[] = []
  const fetch = async (url: string, init?: { signal?: AbortSignal | null }) => {
    hits.push(url)
    if (init?.signal?.aborted) throw new Error('aborted')
    if (o.down) throw Object.assign(new Error('fetch failed'), { cause: { code: 'ETIMEDOUT' } })
    if (url.endsWith('/latest')) return new Response('9.9.9\n')
    if (url.endsWith('/manifest.json')) {
      const platforms: Record<string, unknown> = {}
      for (const p of ['linux-x64', 'linux-arm64', 'linux-x64-musl', 'linux-arm64-musl', 'darwin-x64', 'darwin-arm64'])
        platforms[p] = { binary: 'claude', checksum: o.checksum ?? sum, size: script.length }
      for (const p of ['win32-x64', 'win32-arm64'])
        platforms[p] = { binary: 'claude.exe', checksum: o.checksum ?? sum, size: script.length }
      return new Response(JSON.stringify({ version: '9.9.9', platforms }))
    }
    if (o.hang) {
      // 只给一点数据就再也不动（用户那边卡在「已下载 579 B」）：取消时才报错
      const signal = init?.signal
      const body = new ReadableStream({
        start(c) {
          c.enqueue(new TextEncoder().encode('#!'))
          signal?.addEventListener('abort', () => c.error(new Error('aborted')))
        },
      })
      return new Response(body, { headers: { 'content-length': String(script.length) } })
    }
    return new Response(script, { headers: { 'content-length': String(script.length) } })
  }
  return { fetch, hits }
}

const ctx = (fetch: ReturnType<typeof site>['fetch'], signal = new AbortController().signal) => {
  const lines: string[] = []
  const phases: string[] = []
  return {
    lines,
    phases,
    c: {
      signal,
      env: process.env,
      log: (l: string) => lines.push(l),
      raw: (l: string) => lines.push(l),
      progress: (p: { phase: string }) => phases.push(p.phase),
      timeoutMs: 20_000,
      fetch: fetch as never,
    },
  }
}

test('平台名和官方安装脚本一致', () => {
  assert.equal(releasePlatform('win32', 'x64'), 'win32-x64')
  assert.equal(releasePlatform('win32', 'arm64'), 'win32-arm64')
  assert.equal(releasePlatform('darwin', 'x64', { rosetta: true }), 'darwin-arm64')
  assert.equal(releasePlatform('linux', 'x64', { musl: true }), 'linux-x64-musl')
  assert.equal(releasePlatform('linux', 'arm64'), 'linux-arm64')
})

test('下载、校验后运行 setup，日志和进度一路都有', { skip: process.platform === 'win32' }, async () => {
  const s = site()
  const { c, lines, phases } = ctx(s.fetch)
  const r = await installRelease({ base: BASE, setup: ['install'] }, c)
  assert.equal(r.code, 0)
  assert.ok(
    lines.some((l) => l.includes('setup install')),
    lines.join('\n'),
  )
  assert.ok(lines.some((l) => l.includes('9.9.9')))
  assert.ok(phases.length >= 4, phases.join(','))
})

test('连不上官方地址：抛 ReleaseUnreachable，调用方据此改用 npm', async () => {
  const { c } = ctx(site({ down: true }).fetch)
  await assert.rejects(installRelease({ base: BASE, setup: ['install'] }, c), (e) => e instanceof ReleaseUnreachable)
})

test('SHA256 对不上：不运行 setup', async () => {
  const { c, lines } = ctx(site({ checksum: '0'.repeat(64) }).fetch)
  await assert.rejects(installRelease({ base: BASE, setup: ['install'] }, c), (e) => e instanceof ReleaseUnreachable)
  assert.ok(!lines.some((l) => l.includes('setup install')))
})

test('取消：原样抛出，不当成连不上（不会再去跑 npm）', async () => {
  const ac = new AbortController()
  ac.abort()
  const { c } = ctx(site().fetch, ac.signal)
  await assert.rejects(installRelease({ base: BASE, setup: ['install'] }, c), (e) => !(e instanceof ReleaseUnreachable))
})

test('下载卡住：一段时间没收到数据就停掉，抛 ReleaseUnreachable 让调用方改用 npm', async () => {
  const { c, lines } = ctx(site({ hang: true }).fetch)
  const started = Date.now()
  await assert.rejects(
    installRelease({ base: BASE, setup: ['install'] }, { ...c, stallMs: 1500 }),
    (e) => e instanceof ReleaseUnreachable && /没有收到数据|No data/.test(e.message),
  )
  assert.ok(Date.now() - started < 10_000, '应该按 stallMs 很快停下')
  assert.ok(!lines.some((l) => l.includes('setup install')))
})
