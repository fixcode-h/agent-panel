import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createInlineJobs } from './job-inline.ts'

test('工具在等：跑完的交给它、不再推回；等到上限还没跑完的撤掉登记，之后照常推回', async () => {
  const inline = createInlineJobs()
  assert.equal(inline.claim('x', '没人等'), false)
  const p = inline.wait(['a', 'b'], 50)
  assert.equal(inline.claim('a', 'A 好了'), true)
  assert.deepEqual(await p, [{ id: 'a', text: 'A 好了' }])
  // 上限到了：b 不再有人等，跑完时由调用方推回
  assert.equal(inline.claim('b', 'B 好了'), false)
  const q = inline.wait(['c'], 10_000)
  assert.equal(inline.claim('c', 'C 好了'), true)
  // 全部等到就马上返回，不等上限
  assert.deepEqual(await q, [{ id: 'c', text: 'C 好了' }])
})

test('上限设成 0（端到端测试）：不登记、马上返回，结果照常推回', async () => {
  const jobs = createInlineJobs(0)
  assert.deepEqual(await jobs.wait(['a'], 30_000), [])
  assert.equal(jobs.claim('a', 'x'), false)
})
