import assert from 'node:assert/strict'
import test from 'node:test'
import { SummaryEntry } from './index.ts'
import { mergeEntries, mergeGroup, mergedCount, splitEntry } from './merge.ts'

const e = (over: Partial<SummaryEntry> & { id: string; title: string }) => SummaryEntry.parse({ kind: 'need', ...over })

test('mergeEntries：同 topic、同单子、同标题的合成一条，位置按最早那条，需求和问题不混', () => {
  const items = [
    e({
      id: 'a',
      title: '购物车数量一致',
      topic: '购物车数量',
      status: 'doing',
      content: '加购用接口数量',
      progress: [{ day: '2026-12-02', text: '加购改完' }],
    }),
    e({ id: 'b', title: '搜索支持拼音', content: '存首字母' }),
    e({
      id: 'c',
      title: '购物车数量与结算页保持一致',
      topic: '购物车数量',
      status: 'done',
      approach: '只认服务端数量',
      content: '加购用接口数量。\n结算页接上',
      verify: '两处一致',
      link: 'REQ-12',
      progress: [{ day: '2026-12-04', text: '结算页接上' }],
      code: [{ file: 'a.ts', lang: 'ts', text: 'setCount(n)' }],
    }),
    // 同单子：和 c 是一件事，于是和 a 也是
    e({ id: 'd', title: '别的说法', link: 'REQ-12', code: [{ file: 'a.ts', lang: 'ts', text: 'setCount( n )' }] }),
    // 同标题但是问题：不和需求合
    e({ id: 'f', kind: 'bug', title: '搜索支持拼音' }),
    e({ id: 'g', title: '搜索支持拼音！', content: '混输也能匹配' }),
    // 别的项目里同名的事：是另一件，不合
    e({ id: 'h', project: '后台', title: '搜索支持拼音' }),
  ]
  const out = mergeEntries(items)
  assert.deepEqual(
    out.map((x) => x.id),
    ['a', 'b', 'f', 'h'],
  )
  const cart = out[0]
  assert.equal(cart.title, '购物车数量与结算页保持一致', '标题取最晚那天的')
  assert.equal(cart.status, 'done')
  assert.equal(cart.approach, '只认服务端数量')
  assert.equal(cart.link, 'REQ-12')
  assert.equal(cart.content, '加购用接口数量\n结算页接上', '按点去重（标点不算）')
  assert.equal(cart.code.length, 1, '代码按文件和去空白后的内容去重')
  assert.deepEqual(
    cart.progress.map((p) => p.day),
    ['2026-12-02', '2026-12-04'],
  )
  assert.deepEqual(
    cart.mergedFrom.map((p) => p.id),
    ['a', 'c', 'd'],
  )
  assert.equal(out[1].content, '存首字母\n混输也能匹配')
  assert.equal(mergedCount(out), 3)
  // 拆开还原成原来的几条，原条目不带 mergedFrom
  const back = splitEntry(cart)
  assert.deepEqual(
    back.map((x) => [x.id, x.title, x.mergedFrom.length]),
    [
      ['a', '购物车数量一致', 0],
      ['c', '购物车数量与结算页保持一致', 0],
      ['d', '别的说法', 0],
    ],
  )
  assert.deepEqual(splitEntry(out[2]), [out[2]], '没合并过的原样返回')
})

test('mergeGroup：合过的再合时展开成原条目，只嵌一层；只有一条时原样返回', () => {
  const ab = mergeGroup([e({ id: 'a', title: 'A' }), e({ id: 'b', title: 'B' })])
  const abc = mergeGroup([ab, e({ id: 'c', title: 'C' })])
  assert.deepEqual(
    abc.mergedFrom.map((p) => p.id),
    ['a', 'b', 'c'],
  )
  assert.ok(abc.mergedFrom.every((p) => !('mergedFrom' in p)))
  const one = e({ id: 'x', title: 'X' })
  assert.equal(mergeGroup([one]), one)
})
