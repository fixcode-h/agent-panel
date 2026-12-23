import assert from 'node:assert/strict'
import test from 'node:test'
import { owedText } from './wrap-owed.ts'

test('只差一件：和以前一样一句话说清，怎么做接在后面；门禁自带的开头不重复', () => {
  const r = owedText([{ text: '没有请求收尾：编译还没出结果。', how: '等推回来' }])
  assert.equal(r.info, '没有请求收尾：编译还没出结果。\n\n等推回来')
})

test('差几件：编号列全、后面还要查的写在那一件里；贴过的做法隔一次再贴', () => {
  const items = [
    { text: '还没有真的派过「评审」。', how: '怎么派', then: '意见有没有处置' },
    { text: 'handoff 还缺「关键文件」。' },
  ]
  const a = owedText(items)
  assert.match(a.info, /^没有请求收尾：还差 2 件/)
  assert.match(a.info, /1\. 还没有真的派过「评审」。（这一件做完，面板才能接着查：意见有没有处置）\n2\. handoff 还缺/)
  assert.match(a.info, /怎么派$/)
  const b = owedText(items, a.told)
  assert.doesNotMatch(b.info, /怎么派/)
  assert.match(b.info, /和上次退回时写的一样/)
  // 中间压缩过上下文也找得回来：再下一次重新贴
  assert.match(owedText(items, b.told).info, /怎么派$/)
})
