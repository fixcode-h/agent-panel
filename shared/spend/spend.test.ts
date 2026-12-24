/**
 * 花费：按哪份单价、币种怎么合、账本、全局上限、用量页按供应商和模型分组。运行：npm run test:unit
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import type { Task } from '../schema.ts'
import { Settings } from '../schema.ts'
import { usageReport, type UsageGroup } from '../usage.ts'
import { spendState } from './cap.ts'
import { bucketCost, costNotes, costText } from './bucket.ts'
import { addLedger, LedgerFile, ledgerDays, LedgerRow, periodRows } from './ledger.ts'
import { addSpend, SpendLine, unpricedTokens } from './line.ts'
import { convert, moneyIn, moneyOf } from './money.ts'
import { priceSource, priceUsage } from './price.ts'
import { pricingModel } from '../pricing.ts'
import { SpendSettings, USD_CNY_DEFAULT } from './settings.ts'

const M = 1_000_000
const tokens = (inputTokens: number, outputTokens: number, cacheReadTokens = 0) => ({
  inputTokens,
  outputTokens,
  cacheReadTokens,
  cacheWriteTokens: 0,
})
/** 北京时间周三 10:00（高峰）和 22:00（空闲） */
const PEAK = '2026-12-23T02:00:00Z'
const OFF = '2026-12-23T14:00:00Z'
const flash = { vendor: 'deepseek', id: 'deepseek-flash' }

test('单价来源：用户填的最先；CLI 报的只信 Anthropic 和账号里不认识的；再是官方价；都没有就说没有', () => {
  const price = { input: 1, output: 2, cacheRead: 0, cacheWrite: 0 }
  const claude = { vendor: 'anthropic', id: 'claude-opus' }
  assert.equal(priceSource({ entry: { ...claude, price }, viaApi: false, reports: true }), 'user')
  assert.equal(priceSource({ entry: claude, viaApi: true, reports: true }), 'cli')
  assert.equal(priceSource({ entry: claude, viaApi: true, reports: false }), '')
  assert.equal(priceSource({ entry: flash, viaApi: true, reports: true }), 'builtin')
  assert.equal(priceSource({ entry: { vendor: 'xai', id: 'grok' }, viaApi: true, reports: true }), '')
  assert.equal(priceSource({ viaApi: false, reports: true }), 'cli')
  assert.equal(priceSource({ viaApi: true, reports: true }), '')
})

test('官方价分峰谷、按元；用户填的按他填的币种，没填缓存价按输入价', () => {
  const at = (t: string) =>
    priceUsage(tokens(M, M, M / 2), { entry: flash, viaApi: true, reports: true, at: t, reportedUsd: 99 })
  assert.deepEqual(at(PEAK), { cost: 1 + 0.02 + 8, currency: 'CNY', price: 'builtin' })
  assert.deepEqual(at(OFF), { cost: 0.5 + 0.01 + 4, currency: 'CNY', price: 'builtin' })
  const price = { input: 10, output: 20, cacheRead: 0, cacheWrite: 0 }
  const user = (p: object) =>
    priceUsage(tokens(M, 0, M / 2), {
      entry: { ...flash, price: { ...price, ...p } },
      viaApi: true,
      reports: false,
      at: PEAK,
    })
  assert.deepEqual(user({}), { cost: 10, currency: 'USD', price: 'user' })
  assert.deepEqual(user({ currency: 'CNY', cacheRead: 1 }), { cost: 5.5, currency: 'CNY', price: 'user' })
  assert.deepEqual(priceUsage(tokens(M, 0), { viaApi: true, reports: true, at: PEAK, reportedUsd: 3 }), {
    cost: 0,
    currency: 'USD',
    price: '',
  })
})

const line = (x: object) => SpendLine.parse({ currency: 'CNY', price: 'builtin', ...x })

test('同一家同一个模型合成一行，单价来源不同的另起一行；两种币按固定汇率折', () => {
  const a = line({ api: 'ds', model: 'f', inputTokens: 10, cost: 1 })
  const two = addSpend(addSpend(undefined, a), { ...a, apiName: 'DeepSeek' })
  assert.deepEqual([two.length, two[0].inputTokens, two[0].cost, two[0].apiName], [1, 20, 2, 'DeepSeek'])
  const three = addSpend(two, line({ api: 'ds', model: 'f', inputTokens: 5, price: '', currency: 'USD' }))
  assert.equal(three.length, 2)
  assert.equal(unpricedTokens(three), 5)
  assert.equal(convert(1, 'USD', 'CNY', 7), 7)
  const mix = moneyOf([...three, line({ cost: 1, currency: 'USD', price: 'cli' })])
  assert.deepEqual(mix, { CNY: 2, USD: 1 })
  assert.equal(moneyIn(mix, 'CNY', 7), 9)
})

test('账本：按天合并、坏行丢掉；今天和这个月各取各的', () => {
  const row = (x: object) =>
    LedgerRow.parse({ api: 'ds', model: 'f', currency: 'CNY', price: 'builtin', runs: 1, ...x })
  const day = addLedger(addLedger([], row({ cost: 1 })), row({ cost: 2 }))
  assert.deepEqual([day.length, day[0].cost, day[0].runs], [1, 3, 2])
  assert.equal(addLedger(day, row({ job: 'title' })).length, 2)
  const days = ledgerDays(LedgerFile.parse({ days: { '2026-12-01': [row({ cost: 5 }), 'bad'], '2026-12-24': day } }))
  const now = new Date(2026, 11, 24, 12)
  assert.equal(periodRows(days, 'day', now).length, 1)
  assert.equal(periodRows(days, 'month', now).length, 2)
  assert.equal(periodRows(days, 'month', new Date(2027, 0, 1)).length, 0)
})

test('全局上限：只算走供应商的；八成提醒、到了就拦；没设不拦；没单价的单独报', () => {
  const s = SpendSettings.parse({ cap: 10 })
  const rows = [line({ api: 'ds', cost: 7 }), line({ cli: 'codex', cost: 100, currency: 'USD', price: 'cli' })]
  assert.equal(spendState(s, rows).level, 'ok')
  assert.equal(spendState(s, [...rows, line({ api: 'x', cost: 1 / 7, currency: 'USD', price: 'user' })]).level, 'warn')
  assert.equal(spendState(s, [...rows, line({ api: 'ds', cost: 3 })]).level, 'over')
  assert.equal(spendState(SpendSettings.parse(undefined), rows).on, false)
  assert.equal(spendState(s, [line({ api: 'x', price: '', inputTokens: 9 })]).unpriced, 9)
})

test('设置：旧设置里没有这几块时按默认读出来；三档可以只写一档、也认只有模型名的写法', () => {
  const s = Settings.parse({})
  assert.deepEqual(s.spend, { cap: 0, period: 'month', currency: 'CNY', usdCny: USD_CNY_DEFAULT })
  assert.equal(s.tiers.high.model, '')
  const t = Settings.parse({ tiers: { high: 'ds::m' } }).tiers
  assert.deepEqual([t.high.model, t.medium.model, t.defaultModel], ['ds::m', '', ''])
})

test('用量页按供应商、模型分组：一轮里几家各归各的，轮数不重复数；老记录归到没有记录；小活从账本来', () => {
  const at = new Date(2026, 11, 24, 10).toISOString()
  const turn = (x: object) => ({
    id: 't',
    title: '',
    agentId: '',
    status: 'done',
    startedAt: at,
    endedAt: at,
    waitMs: 0,
    ...x,
  })
  const spend = [
    line({ api: 'ds', apiName: 'DeepSeek', cli: 'claude', model: 'pro', inputTokens: 80, outputTokens: 10, cost: 2 }),
    line({ api: 'ds', apiName: 'DeepSeek', cli: 'claude', model: 'flash', inputTokens: 10, outputTokens: 0, cost: 1 }),
    line({ cli: 'codex', model: 'gpt', inputTokens: 10, outputTokens: 5, currency: 'USD', price: '' }),
  ]
  const usage = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: 0 }
  const tasks = [
    { id: 'a', usage, turns: [turn({ inputTokens: 100, outputTokens: 15, cacheReadTokens: 0, spend })] },
    { id: 'b', usage, turns: [turn({ inputTokens: 7, outputTokens: 1, cacheReadTokens: 0 })] },
  ] as unknown as Task[]
  const ledger = {
    '2026-12-24': [
      LedgerRow.parse({
        api: 'ds',
        model: 'flash',
        inputTokens: 3,
        cost: 0.5,
        currency: 'CNY',
        price: 'builtin',
        job: 'title',
        runs: 2,
      }),
      LedgerRow.parse({
        api: 'ds',
        model: 'pro',
        inputTokens: 90,
        cost: 2,
        currency: 'CNY',
        price: 'builtin',
        runs: 1,
      }),
    ],
  }
  const now = new Date(2026, 11, 24, 12)
  const report = (groupBy: UsageGroup) =>
    usageReport(tasks, { grain: 'day', count: 3, groupBy }, now, undefined, ledger)
  const by = (g: UsageGroup) =>
    Object.fromEntries(report(g).buckets.map((b) => [b.key, [b.inputTokens, b.turns, b.spent.CNY ?? 0, b.label ?? '']]))
  assert.deepEqual(by('provider'), {
    ds: [93, 3, 3.5, 'DeepSeek'],
    'account:codex': [10, 1, 0, ''],
    '': [7, 1, 0, ''],
  })
  assert.deepEqual(by('model').flash, [13, 3, 1.5, ''])
  // 换分组不改合计
  const total = report('time').total
  for (const g of ['provider', 'model', 'task', 'cli'] as const) {
    const x = report(g).total
    assert.deepEqual(
      [x.inputTokens, x.turns, x.tasks, x.spent],
      [total.inputTokens, total.turns, total.tasks, total.spent],
      g,
    )
  }
  assert.deepEqual([total.turns, total.tasks, total.unpriced], [4, 2, 15])
  assert.equal(total.old.peak.inputTokens + total.old.offPeak.inputTokens, 7)
  // 小活不属于哪个对话、哪个角色：两种分组都单独一行，写它的名字
  assert.deepEqual([by('task')['job:title'][3], by('role')['job:title'][3]], ['起标题', '起标题'])
  assert.ok(by('cli').direct)
})

test('用量页的金额：两种币折到一起，老记录按计价模型估；全都没有单价的不写 0 元', () => {
  const none = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 }
  const b = (x: object) => ({ spent: {}, official: {}, unpriced: 0, old: { peak: none, offPeak: none }, ...x })
  const model = pricingModel('deepseek-flash')
  const s = { currency: 'CNY', usdCny: 7 } as const
  const mixed = b({ spent: { CNY: 2, USD: 1 }, official: { CNY: 2 }, old: { peak: tokens(M, 0), offPeak: none } })
  const c = bucketCost(mixed, s, model)
  assert.deepEqual([c.amount, c.guess, c.official], [2 + 7 + 2, 2, 2])
  assert.equal(bucketCost(mixed, { currency: 'USD', usdCny: 7 }, model).amount?.toFixed(6), (11 / 7).toFixed(6))
  assert.equal(costNotes(c, mixed.spent, 7, model).length, 3)
  const unknown = bucketCost(b({ unpriced: 5 }), s, model)
  assert.equal(unknown.amount, null)
  assert.doesNotMatch(costText(unknown), /0/)
  // 有一部分算得出来：给出金额，另说有多少没算进去
  assert.deepEqual([bucketCost(b({ spent: { CNY: 1 }, unpriced: 5 }), s, model).amount], [1])
  assert.equal(bucketCost(b({}), s, model).amount, 0)
  // 计价模型下架了：老记录算不出来，不当成不花钱
  assert.equal(bucketCost(b({ old: mixed.old }), s, undefined).amount, null)
})
