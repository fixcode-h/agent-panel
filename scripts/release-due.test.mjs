// scripts/release-due.mjs 的测试：平时合并不出包，每天出一次，「立即发」马上出
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { lastSlot, releaseDue } from './release-due.mjs'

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

test('备用的点：这天早上已经出过就不再出，没出过才补', () => {
  assert.equal(lastSlot(SLOT), SLOT)
  assert.equal(lastSlot(SLOT - 1), SLOT - 24 * 60 * MIN)
  const spare = { event: 'schedule', released: 'b'.repeat(40), now: SLOT + 30 * MIN }
  assert.equal(due({ ...spare, publishedAt: at(SLOT + 10 * MIN) }), false)
  assert.equal(due({ ...spare, publishedAt: at(SLOT - 14 * 60 * MIN) }), true)
})

test('早上那次没跑：跟着当天的合并补出来；还可能晚到、没漏东西、查不到时照旧攒着', () => {
  const missed = {
    released: 'b'.repeat(40),
    publishedAt: at(SLOT - 14 * 60 * MIN),
    before: 'c'.repeat(40),
    beforeAt: at(SLOT - 60 * MIN),
    now: SLOT + 120 * MIN,
  }
  assert.equal(due(missed), true)
  assert.equal(due({ ...missed, now: SLOT + 60 * MIN }), false)
  assert.equal(due({ ...missed, publishedAt: at(SLOT + 20 * MIN) }), false)
  assert.equal(due({ ...missed, before: missed.released }), false)
  // 过点以后才合进来的，本来就该等第二天
  assert.equal(due({ ...missed, beforeAt: at(SLOT + 30 * MIN) }), false)
  assert.equal(due({ ...missed, publishedAt: '' }), false)
})
