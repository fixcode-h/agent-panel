/**
 * 盯一个对话的实时推送：登记、重连带版本重新登记、合不上时重取整份、撤销和登记的先后。
 * 运行：npm run test:unit
 */
import assert from 'node:assert/strict'
import { test, mock } from 'node:test'
import { calls, FakeSource, flush, installFakes } from './test-kit'

installFakes()
const { watchTask } = await import('./task-watch')

/** 开始盯，onPush 的返回值由 fits 决定 */
function watch(rev = 'r0') {
  FakeSource.all = []
  calls.length = 0
  const got: string[] = []
  let fits = true
  const stop = watchTask('t1', {
    rev,
    onPush: (p) => (got.push(`${p.kind} ${p.rev}`), fits),
    onFail: () => got.push('失败'),
  })
  const sub = () => calls.at(-1)!.body.sub
  return {
    stop,
    got: () => got.splice(0),
    fits: (v: boolean) => (fits = v),
    push: (kind: string, r = '') => FakeSource.last.emit(`task:${sub()}`, { kind, rev: r }),
  }
}
const sent = () => calls.map((c) => [c.path.split('/').at(-1), c.body.conn, c.body.rev])

test('连上才登记，带着手上的版本；断线重连带最后收到的版本重新登记', async () => {
  const w = watch()
  assert.equal(calls.length, 0)
  FakeSource.last.drop()
  assert.deepEqual(w.got(), ['失败'], '首包前连不上要能走到失败提示')
  FakeSource.last.hello('c1')
  w.push('patch', 'r1')
  calls[0].done({ ok: true })
  await flush()
  w.push('patch', 'r2')
  FakeSource.last.drop()
  FakeSource.last.hello('c2')
  assert.deepEqual(sent(), [
    ['open', 'c1', 'r0'],
    ['open', 'c2', 'r2'],
  ])
  w.push('gone')
  FakeSource.last.drop()
  w.stop()
  assert.equal(FakeSource.all.length, 1)
  assert.deepEqual(w.got(), ['patch r1', 'patch r2', '失败'], '对话没了就不再重试')
})

test('增量合不上：不带版本重新登记，整份到之前路上的旧增量不要', async () => {
  const w = watch()
  FakeSource.last.hello('c1')
  w.push('full', 'r1')
  w.fits(false)
  w.push('patch', 'r5')
  w.fits(true)
  w.push('patch', 'r6')
  w.push('full', 'r7')
  w.push('patch', 'r8')
  assert.deepEqual(w.got(), ['full r1', 'patch r5', 'full r7', 'patch r8'])
  assert.deepEqual(sent(), [
    ['open', 'c1', 'r0'],
    ['open', 'c1', ''],
  ])
  w.stop()
})

test('登记失败、服务端读对话出错：提示并隔一会儿重试；服务端说没有这条连接就重开连接', async () => {
  mock.timers.enable({ apis: ['setTimeout'] })
  try {
    const w = watch()
    FakeSource.last.hello('c1')
    calls[0].done('断了')
    await flush()
    mock.timers.tick(3000)
    assert.equal(calls.length, 2)
    calls[1].done({ ok: true })
    await flush()
    w.push('patch', 'r1')
    w.push('error')
    mock.timers.tick(3000)
    assert.deepEqual(sent().at(-1), ['open', 'c1', 'r1'])
    assert.deepEqual(w.got(), ['失败', 'patch r1', '失败'])

    calls[2].done({ ok: false })
    await flush()
    mock.timers.tick(3000)
    assert.equal(FakeSource.all.length, 2)
    FakeSource.last.hello('c2')
    assert.deepEqual(sent().at(-1), ['open', 'c2', 'r1'])
    w.stop()
  } finally {
    mock.timers.reset()
  }
})

test('撤销排在还没返回的登记后面；连接已经换了就不用撤', async () => {
  watch().stop()
  assert.equal(calls.length, 0, '还没连上就撤掉：什么都不用发')

  // 还有别处在用这条连接：撤掉一个对话时连接留着
  const keep = watchTask('t2', { rev: '', onPush: () => true, onFail: () => {} })
  FakeSource.last.hello('c1')
  const w2 = watchTask('t1', { rev: 'r0', onPush: () => true, onFail: () => {} })
  assert.deepEqual(
    calls.map((c) => c.path.split('/').at(-1)),
    ['open', 'open'],
  )
  w2()
  await flush()
  assert.equal(calls.length, 2, '登记还没返回，先不发撤销')
  calls[1].done({ ok: true })
  await flush()
  assert.deepEqual([calls[2].path, calls[2].body.sub], ['/tasks/push/close', calls[1].body.sub])

  const w3 = watchTask('t1', { rev: 'r0', onPush: () => true, onFail: () => {} })
  w3()
  FakeSource.last.drop()
  FakeSource.last.hello('c2')
  calls[3].done({ ok: true })
  await flush()
  assert.equal(calls.filter((c) => c.path.endsWith('close')).length, 1, '旧连接上的登记服务端已经清掉了')
  keep()
})
