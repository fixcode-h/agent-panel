import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import type { ElicitResult } from './elicit.ts'
import { JobBox, type JobRun } from './job-box.ts'

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
/** 手动控制什么时候做完的活 */
function work() {
  let resolve!: (s: string) => void
  let reject!: (e: Error) => void
  const promise = new Promise<string>((yes, no) => ((resolve = yes), (reject = no)))
  const runs: JobRun[] = []
  return { promise, resolve, reject, runs, run: (c: JobRun) => (runs.push(c), promise) }
}
const meta = <X extends object>(x: X = {} as X) => ({ owner: 'a', title: 't', ...x })

test('一样的调用同时到只做一遍；同一条道一次跑一个，取消排队的不碍着后面；别人的编号取不到', async () => {
  const box = new JobBox<string>({ prefix: 'x' })
  const [w1, w2, w3] = [work(), work(), work()]
  const j1 = box.start(meta({ same: 's', lane: 'l' }), w1.run)
  assert.equal(box.start(meta({ same: 's', lane: 'l' }), w1.run), j1)
  assert.notEqual(
    box.start({ owner: 'b', title: 't', same: 's' }, async () => ''),
    j1,
    '不同的人各做各的',
  )
  const j2 = box.start(meta({ lane: 'l' }), w2.run)
  const j3 = box.start(meta({ lane: 'l' }), w3.run)
  await sleep(5)
  assert.deepEqual([w1.runs.length, w2.runs.length, w3.runs.length], [1, 0, 0])
  box.cancel('a', j2.id)
  assert.equal(j2.state, 'cancelled')
  assert.equal(await box.wait('b', j1.id, 0), undefined)
  assert.equal(box.cancel('b', j1.id), false)

  // 取消了但工具不理会：还占着，真的停下才轮到下一个
  box.cancel('a', j1.id)
  await sleep(5)
  assert.deepEqual([j1.state, j1.stopping, w3.runs.length], ['running', true, 0])
  w1.reject(new Error('停了'))
  await box.wait('a', j1.id, 1000)
  await sleep(5)
  assert.deepEqual([j1.state, w2.runs.length, w3.runs.length], ['cancelled', 0, 1])
  w3.resolve('ok')
  assert.equal((await box.wait('a', j3.id, 1000))?.result, 'ok')
})

test('到点先回来，作业接着跑；交结果时连接断了的还算没取，排在取过的前面', async () => {
  const box = new JobBox<string>({ prefix: 'x' })
  const w = work()
  const j = box.start(meta(), w.run)
  assert.equal((await box.wait('a', j.id, 20))?.state, 'running')
  assert.equal((await box.wait('a', j.id, 1000, { signal: AbortSignal.timeout(20) }))?.state, 'running')
  w.resolve('ok')
  const cut = new AbortController()
  assert.equal((await box.wait('a', j.id, 1000, { signal: cut.signal }))?.result, 'ok')
  const j2 = box.start(meta(), async () => 'later')
  await box.wait('a', j2.id, 1000)
  assert.ok(j.taken && j2.taken)
  cut.abort()
  assert.deepEqual(
    box.mine('a').map((x) => x.id),
    [j.id, j2.id],
  )
})

test('执行中问用户：开着窗口时等待的计时停住；没人等着就挂起，下一次 wait 来弹，没人来按没同意', async () => {
  const box = new JobBox<ElicitResult>({ prefix: 'x', parkMs: 80 })
  const ask = (c: JobRun) => c.ask('可以吗', 5000)
  const yes =
    (ms: number, seen: string[] = []) =>
    async (m: string): Promise<ElicitResult> => {
      seen.push(m)
      await sleep(ms)
      return { how: 'accept', ms }
    }
  // 窗口开了 60 毫秒，只肯等 30 毫秒：问的时间不算，所以等得到结果
  const j = box.start(meta(), ask)
  assert.equal((await box.wait('a', j.id, 30, { elicit: yes(60) }))?.result?.how, 'accept')

  // 已经回过编号以后才问
  const go = work()
  const k = box.start(meta(), async (c) => (await go.promise, ask(c)))
  await box.wait('a', k.id, 5, { elicit: yes(0) })
  go.resolve('')
  await sleep(10)
  assert.equal(k.asking, '可以吗')
  const seen: string[] = []
  assert.equal((await box.wait('a', k.id, 1000, { elicit: yes(0, seen) }))?.result?.how, 'accept')
  assert.deepEqual([seen, k.asking], [['可以吗'], undefined])

  const alone = box.start(meta(), ask)
  await sleep(120)
  assert.equal(alone.result?.how, 'gone')
  // 等着的那次调用弹不了窗：不挂着干等，当场回「弹不出来」的样子
  const mute = box.start(meta(), ask)
  assert.deepEqual((await box.wait('a', mute.id, 1000))?.result, { how: 'cancel', ms: 0 })
})

test('写了文件的：重启后做完的还在，没做完的按原来的编号接着跑', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'job-box-'))
  const o = { prefix: 'x', file: path.join(dir, 'jobs.json') }
  try {
    const a = new JobBox<string, { args: number }>(o)
    const done = a.start(meta({ args: 1 }), async () => 'one')
    const half = a.start(meta({ args: 2, same: 's' }), () => new Promise(() => {}))
    const bad = a.start(meta({ args: 3 }), () => new Promise(() => {}))
    await a.wait('a', done.id, 1000)
    a.save(true)

    const b = new JobBox<string, { args: number }>(o)
    b.load()
    assert.equal(
      b.restore((j) => (j.args === 2 ? async () => 'two' : '重启时丢了')),
      1,
    )
    assert.equal(b.running('a', 's')?.id, half.id)
    assert.equal((await b.wait('a', half.id, 1000))?.result, 'two')
    assert.equal((await b.wait('a', done.id, 0))?.result, 'one')
    const lost = await b.wait('a', bad.id, 0)
    assert.deepEqual([lost?.state, lost?.note], ['failed', '重启时丢了'])
    b.save(true)
  } finally {
    await sleep(350) // 等延迟写盘的那一下过去再删
    rmSync(dir, { recursive: true, force: true })
  }
})
