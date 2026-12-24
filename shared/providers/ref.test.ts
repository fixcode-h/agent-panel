/** 「哪家的哪个模型」的写法。运行：npm run test:unit */
import assert from 'node:assert/strict'
import test from 'node:test'
import { bareModel, isProviderRef, keyProvider, modelRef, parseModelRef, runKey } from './ref.ts'

test('四种写法各认各的；模型名里的冒号、斜杠不影响', () => {
  assert.deepEqual(parseModelRef(''), { kind: 'default' })
  assert.deepEqual(parseModelRef('@medium'), { kind: 'tier', tier: 'medium' })
  assert.deepEqual(parseModelRef('opus'), { kind: 'plain', model: 'opus' })
  assert.deepEqual(parseModelRef('llama3:8b'), { kind: 'plain', model: 'llama3:8b' })
  assert.deepEqual(parseModelRef('ab12::x/y:free'), { kind: 'provider', provider: 'ab12', model: 'x/y:free' })
  assert.deepEqual(parseModelRef('account:codex::gpt-6'), {
    kind: 'provider',
    provider: 'account:codex',
    model: 'gpt-6',
    account: 'codex',
  })
})

test('Bedrock 的 ARN 里也有 ::，照旧是裸模型名', () => {
  const arn = 'arn:aws:bedrock:us-east-1::foundation-model/anthropic.claude'
  assert.deepEqual(parseModelRef(arn), { kind: 'plain', model: arn })
  assert.equal(isProviderRef(arn), false)
})

test('拼、拆对得上；只要短名时去掉供应商', () => {
  assert.equal(modelRef('ab12', 'm'), 'ab12::m')
  assert.equal(modelRef('', 'm'), 'm')
  assert.equal(modelRef('ab12', ''), '')
  assert.equal(bareModel('ab12::m'), 'm')
  assert.equal(bareModel('@high'), '@high')
})

test('运行的键：走供应商的不带 CLI，用账号的带', () => {
  assert.equal(runKey({ cli: 'pi', api: 'ab12', model: 'm' }), 'ab12::m')
  assert.equal(runKey({ cli: 'codex', api: '', model: '' }), 'account:codex::*')
  assert.equal(keyProvider('account:codex::gpt'), 'account:codex')
  assert.equal(keyProvider('claude:opus'), '')
})
