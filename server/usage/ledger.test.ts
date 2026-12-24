/**
 * 全局账本的文件和全局上限：跨月、重启、坏文件；提醒只发一次，到上限只拦走供应商的。运行：npm run test:unit
 */
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { ledgerDay, ledgerMonth, LedgerRow } from '../../shared/spend/ledger.ts'
import type { SpendSettings } from '../../shared/spend/settings.ts'

const dir = await mkdtemp(path.join(tmpdir(), 'agent-panel-ledger-'))
process.env.AGENT_PANEL_DATA = dir
const { flushBook } = await import('./book.ts')
const { checkSpend, currentSpend, onSpendOver, spendBlocked } = await import('./cap.ts')
const { ledgerFor, noteSpend } = await import('./ledger.ts')
const { pageEventsApi } = await import('../page-events.ts')
const { updateSettings } = await import('../settings.ts')
const { resetCaches } = await import('../store.ts')
const { openPage } = await import('../tasks/push/test-kit.ts')
const { Hono } = await import('hono')

const row = (x: object = {}) =>
  LedgerRow.parse({ api: 'ds', model: 'f', inputTokens: 10, cost: 1, currency: 'CNY', price: 'builtin', runs: 1, ...x })
/** 退出前写完、再起来从文件读 */
const restart = async () => {
  await flushBook()
  resetCaches()
}

const setCap = (spend: Partial<SpendSettings>) => updateSettings((c) => ({ ...c, spend: { ...c.spend, ...spend } }))
const stopped: string[] = []
onSpendOver((text) => stopped.push(text))

test('跨月各记各的文件，重启后接着加；取一段时间时两头都含', async () => {
  const [jan, feb] = [new Date(2025, 0, 31, 23), new Date(2025, 1, 1, 1)]
  await noteSpend(row(), jan)
  await noteSpend(row({ cost: 2 }), feb)
  await restart()
  await noteSpend(row({ cost: 5 }), jan)
  await flushBook()
  const files = (await readdir(path.join(dir, 'usage'))).filter((f) => f.startsWith('ledger-'))
  assert.deepEqual(files.sort(), ['ledger-2025-01.json', 'ledger-2025-02.json'])
  const days = await ledgerFor(jan, feb)
  assert.deepEqual(
    Object.entries(days).map(([d, r]) => [d, r.length, r[0].cost]),
    [
      ['2025-01-31', 1, 6],
      ['2025-02-01', 1, 2],
    ],
  )
  assert.deepEqual(Object.keys(await ledgerFor(new Date(2025, 1, 1), feb)), ['2025-02-01'])
})

test('还没写盘时导入 / 清空别的数据：这几笔不丢', async () => {
  const at = new Date(2025, 2, 3)
  await noteSpend(row(), at)
  resetCaches()
  await noteSpend(row(), at)
  assert.equal((await ledgerFor(at, at))['2025-03-03'][0].cost, 2)
})

test('文件坏了：原件留档，从 0 接着记，不把坏文件盖掉', async () => {
  const usage = path.join(dir, 'usage')
  await mkdir(usage, { recursive: true })
  await writeFile(path.join(usage, 'ledger-2025-04.json'), '{"days": {"2025-04-0')
  const at = new Date(2025, 3, 5)
  await noteSpend(row(), at)
  await flushBook()
  assert.equal((await ledgerFor(at, at))['2025-04-05'][0].cost, 1)
  const kept = (await readdir(dir, { recursive: true })).filter((f) => /ledger-2025-04.json.broken-\d+$/.test(f))
  assert.equal(kept.length, 1, '坏文件要留一份')
  assert.match(await readFile(path.join(dir, kept[0]), 'utf8'), /2025-04-0$/)
})

test('全局上限：过八成、到上限各通知一次，重启不重复；只拦走供应商的；调高后放行、再到又会提醒', async () => {
  const page = await openPage((p, init) => new Hono().route('/app', pageEventsApi()).request(p, init))
  /** 到现在为止页面收到的「花费」信号带的级别：warn、over 会弹提示，不带的只重取 */
  const told: string[] = []
  const signals = async () => {
    for (let e = await page.next('changed', 100); e; e = await page.next('changed', 100)) {
      const s = e.data as { what: string; keys?: string[] }
      if (s.what === 'spend') told.push(s.keys?.join() ?? '重取')
    }
    return told
  }
  await setCap({ cap: 10, period: 'day' })
  await noteSpend(row({ cost: 7 }))
  // 账号登录跑的是订阅：花再多也不算
  await noteSpend(row({ api: '', cli: 'claude', cost: 100, price: 'cli' }))
  assert.equal((await currentSpend()).spent, 7)
  assert.deepEqual(await signals(), [])
  // 同时来几笔也只提醒一次；重启后不再说一遍
  await Promise.all([noteSpend(row({ cost: 0.5 })), noteSpend(row({ cost: 0.5 })), noteSpend(row({ cost: 0.1 }))])
  await restart()
  await noteSpend(row({ cost: 0.1 }))
  assert.deepEqual(await signals(), ['warn'])
  assert.deepEqual([stopped.length, await spendBlocked('ds')], [0, ''])
  await noteSpend(row({ cost: 2 }))
  assert.equal(stopped.length, 1)
  assert.notEqual(await spendBlocked('ds'), '')
  assert.equal(await spendBlocked(''), '', '用账号跑的不拦')
  await restart()
  await checkSpend()
  assert.deepEqual(await signals(), ['warn', 'over'])
  await setCap({ cap: 100 })
  await checkSpend()
  assert.equal(await spendBlocked('ds'), '')
  await noteSpend(row({ cost: 95 }))
  assert.deepEqual(await signals(), ['warn', 'over', '重取', 'over'])
  await page.close()
})

test('设了上限而账本读不出来（文件一时打不开）：不当成没花钱，先不跑；读得出来以后攒着的补进去', async () => {
  const at = new Date()
  const file = path.join(dir, 'usage', `ledger-${ledgerMonth(ledgerDay(at))}.json`)
  await restart()
  const before = await readFile(file, 'utf8')
  // 同名目录：读的时候报 EISDIR，和被别的程序占着一样是「一时打不开」
  await rm(file)
  await mkdir(file)
  await noteSpend(row({ cost: 1, model: 'late' }), at)
  assert.match(await spendBlocked('ds'), /EISDIR/)
  await rm(file, { recursive: true })
  await writeFile(file, before)
  await flushBook()
  const rows = Object.values(await ledgerFor(at, at)).flat()
  assert.ok(rows.some((r) => r.model === 'late'))
  assert.ok(rows.some((r) => r.model === 'f'))
})
