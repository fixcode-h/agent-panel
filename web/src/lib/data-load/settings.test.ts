import assert from 'node:assert/strict'
import test from 'node:test'
import { Settings } from '@shared/schema'
import { mergePatch, type SettingsPatch } from '@shared/setting-fields/patch'
import { settingsSync } from './settings'

/** 假服务端：收到请求时就算好结果，什么时候答由用例决定 */
function fake() {
  let server = Settings.parse({ userName: '原来' })
  const seen: Settings[] = []
  const calls: { what: string; answer: () => Promise<void>; fail: () => Promise<void> }[] = []
  const settle = () => new Promise<void>((r) => setTimeout(r))
  const later = (what: string, make: () => Settings) =>
    new Promise<Settings>((ok, no) => {
      const s = make()
      calls.push({
        what,
        answer: () => (ok(structuredClone(s)), settle()),
        fail: () => (no(new Error('断了')), settle()),
      })
    })
  const change = (p: SettingsPatch) => (server = Settings.parse(mergePatch(server, p)))
  const sync = settingsSync({
    get: () => later('get', () => server),
    patch: (p) => later(`patch ${JSON.stringify(p)}`, () => change(p)),
    onChange: (s) => seen.push(s),
  })
  return { sync, seen, calls, change, settle, names: () => calls.map((c) => c.what) }
}

test('同一页的几次改动一个接一个发，前一次失败不挡后面的', async () => {
  const f = fake()
  const a = assert.rejects(f.sync.patch({ userName: '甲' }), /断了/)
  const b = f.sync.patch({ openBrowser: false })
  await f.settle()
  assert.deepEqual(f.names(), ['patch {"userName":"甲"}'])
  await f.calls[0].fail()
  await a
  await f.calls[1].answer()
  assert.equal((await b).openBrowser, false)
})

test('别的页面改了重新取：自己的改动在路上时等它落定，取的途中又改了就再取，不会退回旧值', async () => {
  const f = fake()
  void f.sync.load()
  await f.settle()
  await f.calls[0].answer()

  const mine = f.sync.patch({ userName: '我改的' })
  void f.sync.reload()
  await f.settle()
  assert.deepEqual(f.names().slice(1), ['patch {"userName":"我改的"}'])
  await f.calls[1].answer()
  await mine
  assert.equal(f.names()[2], 'get')

  // 取回来的是改之前的：不用它，等改动落定重新取
  const second = f.sync.patch({ userName: '又改了' })
  await f.settle()
  await f.calls[2].answer()
  await f.calls[3].answer()
  await second
  f.change({ openBrowser: false })
  await f.calls[4].answer()
  assert.deepEqual(
    f.seen.map((s) => s.userName),
    ['原来', '我改的', '又改了'],
  )
})

test('取回来内容没变就不动；变了的只换变了的部分', async () => {
  const f = fake()
  const load = async () => {
    void f.sync.reload()
    await f.settle()
    await f.calls.at(-1)!.answer()
  }
  await load()
  await load()
  assert.equal(f.seen.length, 1)
  f.change({ userName: '别的页面改的' })
  await load()
  assert.equal(f.seen[1].userName, '别的页面改的')
  assert.equal(f.seen[1].appearance, f.seen[0].appearance)
})
