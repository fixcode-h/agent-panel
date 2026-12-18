/** 「这份数据变了」的通知和订阅方对不对得上。运行：npm run test:unit */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { changedHits } from './changed.ts'

test('类别不同不算；没限定 key 的通知所有订阅方都算；限定了就只认列出来的', () => {
  assert.equal(changedHits({ type: 'changed', what: 'bugs' }, 'schedules'), false)
  assert.equal(changedHits({ type: 'changed', what: 'flow-runs' }, 'flow-runs', 'p1'), true)
  assert.equal(changedHits({ type: 'changed', what: 'flow-runs', keys: ['p2'] }, 'flow-runs', 'p1'), false)
  assert.equal(changedHits({ type: 'changed', what: 'flow-runs', keys: ['p1', 'p2'] }, 'flow-runs', 'p1'), true)
  // 订阅方没说关心哪个：这一类变了就算
  assert.equal(changedHits({ type: 'changed', what: 'flow-runs', keys: ['p2'] }, 'flow-runs'), true)
})
