// scripts/release-due.mjs 的测试：平时合并不出包，每天出一次，「立即发」马上出；不漏出，同一个提交也不出两版
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { contains, lastSlot, owedAt, releaseAgain, releaseDue } from './release-due.mjs'

for (const k of Object.keys(process.env)) if (k.startsWith('GIT_')) delete process.env[k]
const HEAD = 'a'.repeat(40)
const due = (over) => releaseDue({ event: 'push', head: HEAD, ...over }).due

test('合并到主干默认攒着，合并说明里写了 [立即发] 才马上出', () => {
  assert.equal(due({ message: 'Merge pull request #600 from o/dev\n\ndev' }), false)
  assert.equal(due({ message: 'Merge pull request #600 from o/dev\n\n[立即发] 面板起不来' }), true)
})

test('每天那次：主干有新提交才出；查不到上一版时照常出', () => {
  assert.equal(due({ event: 'schedule', released: HEAD }), false)
  assert.equal(due({ event: 'schedule', released: 'b'.repeat(40) }), true)
  assert.equal(due({ event: 'schedule', released: '' }), true)
})

test('手动运行：一定出', () => {
  assert.equal(due({ event: 'workflow_dispatch', released: HEAD }), true)
})

// 北京 2026-12-24 7:37 = UTC 12-23 23:37
const SLOT = Date.UTC(2026, 11, 23, 23, 37)
const MIN = 60_000
const at = (ms) => new Date(ms).toISOString()

test('备用的点：这天早上已经出过就不再出，没出过才补；过点以后才发完、落下了东西的也补', () => {
  assert.equal(lastSlot(SLOT), SLOT)
  assert.equal(lastSlot(SLOT - 1), SLOT - 24 * 60 * MIN)
  const spare = { event: 'schedule', released: 'b'.repeat(40), now: SLOT + 30 * MIN }
  assert.equal(due({ ...spare, publishedAt: at(SLOT + 10 * MIN) }), false)
  assert.equal(due({ ...spare, publishedAt: at(SLOT - 14 * 60 * MIN) }), true)
  assert.equal(due({ ...spare, publishedAt: at(SLOT + 10 * MIN), owed: true }), true)
})

test('早上那次没跑：跟着当天的合并补出来；还可能晚到、没漏东西、查不到时照旧攒着', () => {
  const missed = { owed: true, now: SLOT + 120 * MIN }
  assert.equal(due(missed), true)
  assert.equal(due({ ...missed, now: SLOT + 60 * MIN }), false)
  assert.equal(due({ ...missed, owed: false }), false)
  assert.equal(due({ ...missed, owed: undefined }), false)
})

test('早上落下了没有：过点以后又合过几次也认得出，过点以后才合进来的不算；排到出包时已经发过的不再出', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'release-due-'))
  const git = (when, ...args) => {
    const env = { ...process.env, GIT_AUTHOR_DATE: at(when), GIT_COMMITTER_DATE: at(when) }
    return execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd: dir, env })
      .toString()
      .trim()
  }
  /** dev 上在 made 时提交、when 时合进主干，返回合并提交 */
  const merge = (made, when) => {
    git(made, 'switch', '-q', 'dev')
    git(made, 'commit', '-q', '--allow-empty', '-m', 'x')
    git(when, 'switch', '-q', 'main')
    git(when, 'merge', '-q', '--no-ff', '-m', 'merge', 'dev')
    return git(when, 'rev-parse', 'HEAD')
  }
  try {
    git(SLOT - 900 * MIN, 'init', '-q', '-b', 'main')
    git(SLOT - 900 * MIN, 'commit', '-q', '--allow-empty', '-m', 'init')
    git(SLOT - 900 * MIN, 'branch', 'dev')
    const old = merge(SLOT - 800 * MIN, SLOT - 790 * MIN)
    const before = merge(SLOT - 70 * MIN, SLOT - 60 * MIN)
    // 过点以前就在 dev 上提交了，过点以后才合
    const q = merge(SLOT - 10 * MIN, SLOT + 50 * MIN)
    const r = merge(SLOT + 100 * MIN, SLOT + 120 * MIN)
    const owed = (head, released) => owedAt(dir, { head, released, slot: SLOT })
    assert.equal(owed(r, old), true, '只看上一次合并之后的主干，会以为没漏')
    assert.equal(owed(r, before), false)
    assert.equal(owed(r, q), false)
    assert.equal(owed(r, ''), undefined)
    assert.equal(owed(r, 'c'.repeat(40)), undefined, '本地没有那个提交')

    const again = (event, released, head) => releaseAgain({ event, inLatest: contains(dir, released, head) }).due
    assert.equal(again('schedule', q, q), false, '早上那次和备用的点出的是同一个提交')
    assert.equal(again('push', r, q), false, '检查得慢的旧提交')
    assert.equal(again('schedule', before, q), true)
    assert.equal(again('schedule', '', q), true, '查不到照出')
    assert.equal(again('workflow_dispatch', q, q), true)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
