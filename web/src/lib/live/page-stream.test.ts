/**
 * 页面事件流的唯一一条连接：在后台让出、切回前台重连，浏览器放弃重连后自己重开，换了连接订阅还在。
 * 运行：npm run test:unit
 */
import assert from 'node:assert/strict'
import { test, mock } from 'node:test'
import { FakeSource, installFakes, lifecycle, setHidden } from './test-kit'

installFakes()
const { openPageStream, onPageConn, pageConn, pageConnGone } = await import('./page-stream')

function page() {
  FakeSource.all = []
  const got: string[] = []
  const stream = openPageStream()
  stream.on('tasks', () => got.push('tasks'))
  stream.onReconnect(() => got.push('补取'))
  const off = onPageConn((c) => got.push(c))
  return { got: () => got.splice(0), stop: () => (off(), stream.close(), setHidden(false)) }
}

test('让出：在前台、或者是刚连上的那个就不理；在后台的关掉连接，切回前台马上重连并补取', () => {
  const p = page()
  FakeSource.last.hello('c1')
  assert.deepEqual(p.got(), ['c1'], '第一次连上不用补取')
  FakeSource.last.emit('yield', { keep: 'x' })
  setHidden(true)
  FakeSource.last.emit('yield', { keep: 'c1' })
  assert.equal(FakeSource.last.readyState, 1)

  const old = FakeSource.last
  old.emit('yield', { keep: 'x' })
  assert.equal(old.readyState, FakeSource.CLOSED)
  assert.equal(pageConn(), '')
  old.emit('tasks')
  // 在后台又有组件来订阅：还是不连，等切回前台
  const more = openPageStream()
  assert.equal(FakeSource.all.length, 1)

  setHidden(false)
  assert.equal(FakeSource.all.length, 2)
  p.got()
  FakeSource.last.hello('c2')
  FakeSource.last.emit('tasks')
  assert.deepEqual(p.got(), ['补取', 'c2', 'tasks'], '订阅跟着换到新连接上')
  setHidden(true)
  setHidden(false)
  assert.equal(FakeSource.all.length, 2, '没让出过的切换不重连')
  more.close()
  p.stop()
  assert.equal(FakeSource.last.readyState, FakeSource.CLOSED, '都撤掉了就关连接')
})

test('标签页休眠：先关掉连接（休眠了收不到让出信号，会一直占着），醒来就重连；让出过的醒来仍等切回前台', () => {
  const p = page()
  FakeSource.last.hello('c1')
  setHidden(true)
  lifecycle('freeze')
  assert.equal(FakeSource.last.readyState, FakeSource.CLOSED)
  lifecycle('resume')
  assert.equal(FakeSource.all.length, 2, '还在后台也连回来，通知要它收')
  FakeSource.last.hello('c2')
  assert.deepEqual(p.got(), ['c1', '补取', 'c2'])

  FakeSource.last.emit('yield', { keep: 'x' })
  lifecycle('freeze')
  lifecycle('resume')
  assert.equal(FakeSource.all.length, 2)
  setHidden(false)
  assert.equal(FakeSource.all.length, 3)
  p.stop()
  lifecycle('freeze')
  lifecycle('resume')
  assert.equal(FakeSource.all.length, 3, '都撤掉了，醒来不再连')
})

test('断线：浏览器自己重连的不动它；服务端回了错误状态、或者说没有这条连接，隔一会儿自己重开', () => {
  mock.timers.enable({ apis: ['setTimeout'] })
  try {
    const p = page()
    FakeSource.last.hello('c1')
    FakeSource.last.drop()
    assert.equal(pageConn(), '', '断着的时候没有连接 id，不拿旧的去登记')
    mock.timers.tick(10_000)
    assert.equal(FakeSource.all.length, 1)
    FakeSource.last.hello('c2')
    assert.deepEqual(p.got(), ['c1', '补取', 'c2'])

    FakeSource.last.drop(true)
    mock.timers.tick(3000)
    assert.equal(FakeSource.all.length, 2)
    FakeSource.last.hello('c3')
    pageConnGone('c2')
    mock.timers.tick(3000)
    assert.equal(FakeSource.all.length, 2, '说的是旧连接，不管')
    pageConnGone('c3')
    mock.timers.tick(3000)
    assert.equal(FakeSource.all.length, 3)
    p.stop()
  } finally {
    mock.timers.reset()
  }
})
