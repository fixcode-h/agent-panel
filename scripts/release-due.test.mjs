// scripts/release-due.mjs 的测试：平时合并不出包，每天出一次，「立即发」马上出
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { releaseDue } from './release-due.mjs'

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
