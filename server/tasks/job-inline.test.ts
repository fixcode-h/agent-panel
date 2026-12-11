import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createInlineJobs } from './job-inline.ts'

test('工具在等：跑完的交给它、不再推回；等到上限还没跑完的撤掉登记，之后照常推回', async () => {
  const inline = createInlineJobs()
  assert.equal(inline.claim('x', '没人等'), false)
  const p = inline.wait(['a', 'b'], 50)
  assert.equal(inline.claim('a', 'A 好了'), true)
  assert.deepEqual(await p, { done: [{ id: 'a', text: 'A 好了' }], stop: { why: 'cap' } })
  // 上限到了：b 不再有人等，跑完时由调用方推回
  assert.equal(inline.claim('b', 'B 好了'), false)
  const q = inline.wait(['c'], 10_000)
  assert.equal(inline.claim('c', 'C 好了'), true)
  // 全部等到就马上返回，不等上限
  assert.deepEqual(await q, { done: [{ id: 'c', text: 'C 好了' }] })
})

test('上限设成 0（端到端测试）：不登记、马上返回，结果照常推回', async () => {
  const jobs = createInlineJobs(0)
  assert.deepEqual(await jobs.wait(['a'], 30_000), { done: [] })
  assert.equal(jobs.claim('a', 'x'), false)
})

test('等待提前结束：可能卡住的提醒、这个对话来了新消息、CLI 断开（等到的结果交回去推）', async () => {
  const lost: string[] = []
  const inline = createInlineJobs(undefined, (taskId, id, text) => lost.push(`${taskId}/${id}/${text}`))
  const stalled = inline.wait(['a'], 10_000, { taskId: 't1' })
  assert.equal(inline.waiting('a'), true)
  assert.equal(inline.nudge('a', '可能卡住了'), true)
  assert.deepEqual(await stalled, { done: [], stop: { why: 'notice', note: '可能卡住了' } })
  assert.equal(inline.nudge('a', '没人等了'), false)
  // 只打断这个对话名下的等待
  const mine = inline.wait(['b'], 10_000, { taskId: 't1' })
  const other = inline.wait(['c'], 10_000, { taskId: 't2' })
  inline.interrupt('t1')
  assert.deepEqual(await mine, { done: [], stop: { why: 'message' } })
  assert.equal(inline.claim('c', 'C 好了'), true)
  assert.deepEqual(await other, { done: [{ id: 'c', text: 'C 好了' }] })
  // CLI 断开：返回值没人收，已经等到的那条交回去照常推回，没等到的撤掉登记
  const ac = new AbortController()
  const gone = inline.wait(['d', 'e'], 10_000, { taskId: 't1', signal: ac.signal })
  inline.claim('d', 'D 好了')
  ac.abort()
  assert.deepEqual((await gone).done, [])
  assert.deepEqual(lost, ['t1/d/D 好了'])
  assert.equal(inline.claim('e', 'E 好了'), false)
})
