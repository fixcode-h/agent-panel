/** 快速模式的取值规则：开不了时设置开着也不传（前端的闪电和服务端拼参数共用这一套） */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { effectiveFast, fastAvailable } from './fast.ts'

test('快速模式：CLI 没有、API 方式、模型没标支持时开不了；模型列表还没读到时交给 CLI', () => {
  assert.equal(fastAvailable({ defines: false }), false)
  assert.equal(fastAvailable({ defines: true, auth: 'api', model: { known: true, fast: {} } }), false)
  assert.equal(fastAvailable({ defines: true, auth: 'account', model: { known: true } }), false)
  assert.equal(fastAvailable({ defines: true, auth: 'account', model: { known: true, fast: {} } }), true)
  assert.equal(fastAvailable({ defines: true, model: { known: false } }), true)
  assert.equal(effectiveFast(true, true), true)
  assert.equal(effectiveFast(true, false), false)
  assert.equal(effectiveFast(false, true), false)
})
