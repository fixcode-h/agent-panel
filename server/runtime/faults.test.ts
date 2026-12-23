/** 没人接住的错误：哪些不退出、怎么合并着告诉用户。真服务端里的表现见 scripts/e2e/19-crash-guard.mjs */
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import net from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import type { PanelFault } from '../../shared/live/panel-fault.ts'

const dir = mkdtempSync(path.join(tmpdir(), 'panel-faults-'))
process.env.AGENT_PANEL_APP_DIR = dir
const { createFaultReporter, faultKind } = await import('./faults.ts')
test.after(() => rmSync(dir, { recursive: true, force: true }))

const err = (code: string, syscall?: string, more = {}) =>
  Object.assign(new Error(`${code}, ${syscall}`), { code, syscall, ...more })

test('外面的东西不对不退出：程序起不来、连不上、文件写不进去', async () => {
  // 前两个用 Node 真报出来的错误，免得手写的字段和实际对不上
  const [spawned] = await once(spawn('no-such-program-for-test'), 'error')
  assert.equal(faultKind(spawned), 'program')
  const [refused] = await once(net.connect(1, 'localhost'), 'error')
  assert.equal(faultKind(refused), 'connect', 'localhost 两个地址都连不上时是 AggregateError')
  for (const [code, syscall, kind] of [
    ['EACCES', 'spawn /opt/tool', 'program'],
    ['EPERM', 'kill', 'program'],
    ['ETIMEDOUT', 'connect', 'connect'],
    ['ENOTFOUND', 'getaddrinfo', 'connect'],
    ['ECONNRESET', 'read', 'connect'],
    ['ECONNRESET', undefined, 'connect'],
    ['EADDRINUSE', 'listen', 'connect'],
    ['ENOSPC', 'write', 'file'],
    ['EBUSY', 'open', 'file'],
    ['EPERM', 'unlink', 'file'],
    ['EOF', 'write', 'pipe'],
    ['EPIPE', 'write', 'pipe'],
    ['ECONNRESET', 'write', 'pipe'],
  ] as const)
    assert.equal(faultKind(err(code, syscall)), kind, `${syscall} ${code}`)
  // fetch 的正文读到一半断了：外面是没有 code 的 TypeError
  assert.equal(faultKind(new TypeError('terminated', { cause: err('UND_ERR_SOCKET') })), 'connect')
})

test('程序自己的错误照旧退出', () => {
  for (const e of [
    new TypeError('x is undefined'),
    new assert.AssertionError({ message: '断言失败' }),
    new Error('写文件失败'),
    err('ERR_INVALID_ARG_TYPE'),
    err('EBADF', 'write'),
    err('EINVAL', 'open'),
    err('EOF', 'read'),
    new TypeError('坏了', { cause: err('ENOSPC', 'write') }),
    new AggregateError([err('ECONNREFUSED', 'connect'), new TypeError('x')]),
    new AggregateError([]),
    '字符串',
    undefined,
  ])
    assert.equal(faultKind(e), null, String(e))
})

test('同一种错误合并：第一次马上报，之后到点报一次总数，消停了重新算；没有页面时攒着', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const told: PanelFault[] = []
  let pages = 1
  const r = createFaultReporter((f) => {
    if (pages) told.push(f)
    return pages
  }, 1000)
  const refused = (port: number) => err('ECONNREFUSED', 'connect', { address: '127.0.0.1', port })
  for (let i = 0; i < 50; i++) r.report('connect', refused(9001))
  r.report('connect', refused(9002))
  // 盘满时每个文件都写不进去：合成一条
  r.report('file', err('ENOSPC', 'write', { path: '/a.log' }), '编译')
  r.report('file', err('ENOSPC', 'open', { path: '/b.log' }))
  // 没权限按目录算：同一个目录里的合成一条，别的目录另算
  for (const f of ['/runs/1.log', '/runs/2.log', '/cache/x']) r.report('file', err('EACCES', 'open', { path: f }))
  assert.deepEqual(
    told.map((f) => [f.what, f.count]),
    [
      ['127.0.0.1:9001', 1],
      ['127.0.0.1:9002', 1],
      ['编译', 1],
      ['/runs/1.log', 1],
      ['/cache/x', 1],
    ],
  )
  told.length = 0
  t.mock.timers.tick(1000)
  assert.deepEqual(
    told.map((f) => f.count),
    [50, 2, 2],
    '只有又出现过的才再报',
  )
  t.mock.timers.tick(1000)
  pages = 0
  r.report('connect', refused(9001))
  assert.equal(told.length, 3)
  assert.deepEqual(
    r.takeWaiting().map((f) => [f.what, f.count]),
    [['127.0.0.1:9001', 1]],
    '消停过，重新从 1 算；页面连上时补上',
  )
  assert.equal(r.takeWaiting().length, 0)
})
