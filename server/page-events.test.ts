/**
 * 页面事件流（server/page-events.ts）：开着的页面太多时让后台的让出连接；一直不收的页面断开，不无限攒。
 * 运行：npm run test:unit
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import { pageEventsApi, pageOpen, signalPages } from './page-events.ts'
import { openPage } from './tasks/push/test-kit.ts'

const app = pageEventsApi()
const open = (ua = 'pc') =>
  openPage((path, init) =>
    app.request(path.slice(4), { ...init, headers: { ...(init?.headers as object), 'user-agent': ua } }),
  )

test('同一个浏览器开到第 5 个页面：它的页面都收到让出信号，写明刚连上的那个留着；没到时、别的浏览器打开时不发', async () => {
  const pages = []
  for (let i = 0; i < 4; i++) pages.push(await open())
  const phone = await open('phone')
  assert.equal(await pages[0].next('yield', 50), null, '电脑 4 个加手机 1 个时不发')
  const last = await open()
  for (const p of [...pages, last]) assert.deepEqual((await p.next('yield'))?.data, { type: 'yield', keep: last.conn })
  assert.equal(await phone.next('yield', 50), null)
  await phone.close()
  // 后台的让出以后再开新的，数的是还连着的
  for (const p of pages) await p.close()
  const again = await open()
  assert.equal(await again.next('yield', 50), null)
  for (const p of [last, again]) await p.close()
})

const nextAction = async (p: Awaited<ReturnType<typeof open>>) => {
  const e = await p.next('ui')
  assert.ok(e, '收得到的页面不该断')
  return (e.data as { action: string }).action
}

test('一直不收的页面攒到上限就断开，内存不会一直涨；收得到的页面不受影响', async () => {
  const [stuck, good] = [await open(), await open()]
  for (let i = 0; i < 1200; i++) {
    signalPages({ type: 'ui', action: String(i), args: {} })
    // 只有 good 在收
    if (i % 100 === 99) for (let got = ''; got !== String(i);) got = await nextAction(good)
  }
  assert.equal(pageOpen(stuck.conn), false)
  assert.equal(pageOpen(good.conn), true)
  await Promise.all([stuck.close(), good.close()])
})
