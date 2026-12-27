import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import test from 'node:test'
import { NET_GUARD_CS, NET_GUARD_VERSION } from './net-guard-source.ts'

/**
 * 每个版本号对应的 C# 源码（含拼进去的 net-guard-check-source.ts、kernel-service-source.ts）的 SHA256。改了源码：版本号加 1，在这里加一行，旧的行不动。
 *
 * 为什么钉在这里：面板只比版本号决定要不要提示用户重装（windows.ts 的 guardVersion）。改了 C# 忘了加 1，
 * 老用户机器上一直跑旧服务、面板还显示「已装好」，修复等于没发出去；入口开放之前就漏过两次（ea21f44、92e0e94）
 */
const SOURCES: Record<number, string> = {
  1: '4c9b85a77008885cb798de6a45aa57ef5ff54c349c2304acdd6c0b271e987c4c',
  2: '556ae0940bf5785cc5e53249ffc38929761720a7319d28cc2607ca9e9f277c57',
}

test('兜底服务的 C# 改了就要加版本号，不然老用户收不到重装提示', () => {
  const now = createHash('sha256').update(NET_GUARD_CS).digest('hex')
  const here = 'server/tools/app-proxy/capture/net-guard-source.test.ts 的 SOURCES'
  const pinned = SOURCES[NET_GUARD_VERSION]
  assert.ok(
    pinned,
    `NET_GUARD_VERSION 是 ${NET_GUARD_VERSION}，还没登记它的源码：在 ${here} 加一行\n  ${NET_GUARD_VERSION}: '${now}',`,
  )
  assert.equal(
    now,
    pinned,
    `兜底服务的 C# 改了，但 NET_GUARD_VERSION 还是 ${NET_GUARD_VERSION}，已经装过的用户不会收到重装提示，会一直跑旧服务。\n` +
      `怎么改：\n` +
      `  1. net-guard-source.ts 里把 NET_GUARD_VERSION 改成 ${NET_GUARD_VERSION + 1}；\n` +
      `  2. 在 ${here} 加一行（旧的行不动）：\n     ${NET_GUARD_VERSION + 1}: '${now}',\n` +
      `只改了 C# 里的注释、编译出来一样时不用让用户重装：版本号不动，把第 ${NET_GUARD_VERSION} 行换成上面这个哈希。\n` +
      `这个版本号还没合到 main、没有用户装过时也一样，换哈希就行。`,
  )
  // 和上一版一样：版本号加了、源码其实没变，会让用户白重装一次。只和上一版比：退回更早的写法是正常的新版本
  assert.notEqual(
    pinned,
    SOURCES[NET_GUARD_VERSION - 1],
    `兜底服务的 C# 和第 ${NET_GUARD_VERSION - 1} 版一样，不用加版本号`,
  )
})
