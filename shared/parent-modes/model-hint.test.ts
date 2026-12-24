/** 「全能」配弱一点的模型时的提示。运行：npm run test:unit */
import assert from 'node:assert/strict'
import test from 'node:test'
import { parentModelHint } from './model-hint.ts'

test('全能配中档、弱档时提示；强档、目录里没有的、协调模式都不提示', () => {
  const weak = { tier: 'low' as const, matched: true, label: 'DeepSeek Flash' }
  assert.match(parentModelHint({ parentMode: 'solo' }, weak), /DeepSeek Flash.*协调/)
  assert.equal(parentModelHint({ parentMode: 'solo' }, { ...weak, tier: 'high' }), '')
  assert.equal(parentModelHint({ parentMode: 'solo' }, { ...weak, matched: false }), '')
  assert.equal(parentModelHint({ parentMode: 'coordinate' }, weak), '')
  assert.equal(parentModelHint(undefined, weak), '')
})
