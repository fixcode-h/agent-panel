/**
 * 任务列表什么时候重新拉：在后台时只有更新时间变就先记着，回到前台补一次；状态变了、重连上照样马上拉。
 * 运行：npm run test:unit
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { FakeSource, installFakes, setHidden } from './test-kit'

installFakes()
const { openPageStream } = await import('./page-stream')
const { onTaskList } = await import('./events')

test('在后台：只有更新时间变先记着，回到前台拉一次；状态变了、重连上马上拉', () => {
  const es = openPageStream()
  let n = 0
  const pulled = () => [n, (n = 0)][0]
  const off = onTaskList(es, () => n++)
  FakeSource.last.hello('c1')
  FakeSource.last.emit('tasks', { minor: true })
  assert.equal(pulled(), 1, '在前台照常拉')

  setHidden(true)
  for (let i = 0; i < 5; i++) FakeSource.last.emit('tasks', { minor: true })
  assert.equal(pulled(), 0)
  setHidden(false)
  assert.equal(pulled(), 1, '回到前台补一次')
  setHidden(true)
  setHidden(false)
  assert.equal(pulled(), 0, '没欠着就不拉')

  setHidden(true)
  FakeSource.last.emit('tasks', { minor: true })
  FakeSource.last.emit('tasks', { minor: false })
  assert.equal(pulled(), 1, '系统通知要用，后台也马上拉')
  setHidden(false)
  assert.equal(pulled(), 0, '刚拉过，不重复')
  FakeSource.last.drop()
  FakeSource.last.hello('c2')
  assert.equal(pulled(), 1)

  setHidden(true)
  FakeSource.last.emit('tasks', { minor: true })
  off()
  es.close()
  setHidden(false)
  assert.equal(pulled(), 0, '撤掉以后不再拉')
})
