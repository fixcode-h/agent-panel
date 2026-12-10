import assert from 'node:assert/strict'
import test from 'node:test'
import { retiredPluginNote } from './retired.ts'

test('下线的插件给出卸载说明，其他插件不受影响', () => {
  assert.match(retiredPluginNote('comfy'), /卸载/)
  assert.equal(retiredPluginNote('gpt-image'), '')
})
