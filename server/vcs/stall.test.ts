// P4 服务器没响应时的短期熔断（server/vcs/stall.ts、run.ts 的 auto）：顺带跑的不再每次等满，到点自动再试，用户点的不受影响
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { p4Runner } from '../p4-split.ts'
import { fakeP4Workspace, noFakeP4 } from './fixtures/fake-p4.ts'
import { vcsDown, vcsExec } from './run.ts'
import { createStall } from './stall.ts'

test('超时后 45 秒内不再等，到点只放一个去试、最多等 8 秒；试通了或别的命令跑通了就恢复，马上被拒绝的不算', () => {
  let now = 0
  const s = createStall(() => now)
  const slow = { timedOut: true, stderr: '', ms: 60_000 }
  const good = { stderr: '', ms: 20 }
  assert.deepEqual(s.check('/ws'), {})
  s.settle('/ws', { stderr: 'Connect to server failed; check $P4PORT.', ms: 50 })
  assert.deepEqual(s.check('/ws'), {}, '服务没开、马上被拒绝：再试也不费时间')
  s.settle('/ws', slow)
  now = 44_000
  assert.deepEqual(s.check('/ws'), { wait: 1000 })
  assert.deepEqual(s.check('/other'), {}, '别的工作区不受影响')
  now = 45_000
  assert.deepEqual(s.check('/ws'), { limit: 8000 })
  assert.deepEqual(s.check('/ws'), { wait: 8000 }, '同时存几个文件时，别的照样不等')
  s.settle('/ws', slow)
  assert.deepEqual(s.check('/ws'), { wait: 45_000 }, '试了还是不通，再歇一轮')
  s.alive('/elsewhere')
  assert.ok(s.check('/ws').wait)
  s.alive('/ws/sub')
  assert.deepEqual(s.check('/ws'), {})
  s.settle('/ws', { stderr: 'TCP connect to p4:1666 failed. connection timed out', ms: 21_000 })
  assert.ok(s.check('/ws').wait, '防火墙丢包时 p4 自己等很久才报连不上，也算')
  now += 45_000
  s.check('/ws')
  s.settle('/ws', good)
  assert.deepEqual(s.check('/ws'), {})
  s.settle('/ws', slow)
  now += 11 * 60_000
  assert.deepEqual(s.check('/ws'), {}, '很久没再试过：当没发生，照常等满')
})

test(
  '接到统一入口上：顺带跑的超时一次后马上返回、不起进程；用户点的照常跑，跑通了就恢复',
  { skip: noFakeP4 },
  async () => {
    const ws = fakeP4Workspace()
    ws.inDepot('a.txt')
    ws.patch({ hang: true })
    const auto = { auto: ws.root, timeoutMs: 300 }
    assert.equal((await vcsExec('p4', ['edit', ws.at('a.txt')], ws.root, auto)).timedOut, true)
    const n = ws.count()
    const run = p4Runner(ws.root, { auto: ws.root })
    const r = await run(['edit', ws.at('a.txt')])
    assert.equal(ws.count(), n, '没有再起 p4')
    assert.match(r.err, /^p4 edit：服务器刚才一直没有响应.*秒后自动再试/)
    assert.ok(vcsDown(r.err))
    ws.patch({ hang: false })
    assert.ok((await p4Runner(ws.root)(['edit', ws.at('a.txt')])).ok, '用户点的不看熔断')
    assert.ok((await run(['revert', '-k', ws.at('a.txt')])).ok, '跑通过就不用再歇')
    assert.deepEqual(ws.opened(), {})
  },
)
