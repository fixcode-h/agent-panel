import { test } from 'node:test'
import assert from 'node:assert/strict'
import { costKnown, priceCost } from './price.ts'
import { ModelCatalogEntry } from './catalog.ts'

test('CLI 不报费用时按填的单价折算：每百万 token 的价 × 用量', () => {
  const price = { input: 2, output: 8, cacheRead: 0.5, cacheWrite: 0 }
  const cost = priceCost(price, { addInput: 3_000_000, addOutput: 500_000, addCacheRead: 2_000_000 })
  assert.equal(cost, 2 + 4 + 1)
})

test('没填单价：费用记 0（界面写费用未知），不瞎估', () => {
  assert.equal(priceCost(undefined, { addInput: 1_000_000, addOutput: 1_000_000 }), 0)
})

test('模型目录的单价可以不填；填了缓存价可以省', () => {
  const base = { vendor: 'openai', id: 'm', context: 1000, maxOutput: 100 }
  assert.equal(ModelCatalogEntry.parse(base).price, undefined)
  assert.deepEqual(ModelCatalogEntry.parse({ ...base, price: { input: 1, output: 2 } }).price, {
    input: 1,
    output: 2,
    cacheRead: 0,
    cacheWrite: 0,
  })
})

test('缓存命中算在输入里：命中的按缓存价算，不再连同输入价算两遍', () => {
  // DeepSeek Flash 高峰价换成同样的数字：100 万输入、90 万命中、1 万输出，实际 0.316；以前算成 2.116
  const price = { input: 2, output: 8, cacheRead: 0.04, cacheWrite: 0 }
  const cost = priceCost(price, { addInput: 1_000_000, addCacheRead: 900_000, addOutput: 10_000 })
  assert.ok(Math.abs(cost - 0.316) < 1e-9, String(cost))
  // 缓存价没填：命中和写入都按输入价，不当成不要钱
  const plain = { input: 2, output: 8, cacheRead: 0, cacheWrite: 0 }
  assert.equal(priceCost(plain, { addInput: 1_000_000, addCacheRead: 900_000, addCacheWrite: 50_000 }), 2)
})

test('费用算不算得出来：别家模型不看 CLI 报的，只看有没有单价', () => {
  const price = { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 }
  assert.equal(costKnown(true, { vendor: 'deepseek' }), false)
  assert.equal(costKnown(true, { vendor: 'deepseek', price }), true)
  assert.equal(costKnown(true, { vendor: 'anthropic' }), true)
  assert.equal(costKnown(true, undefined), true)
  assert.equal(costKnown(false, { vendor: 'openai' }), false)
  assert.equal(costKnown(false, { vendor: 'openai', price }), true)
})
