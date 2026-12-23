/** 要先升级的旧插件（ADR 0093 的代跑去掉以后）。运行：npx tsx --test shared/plugins/outdated.test.ts */
import assert from 'node:assert/strict'
import test from 'node:test'
import { outdatedPluginNote } from './outdated.ts'

test('只有用到已去掉能力的那几版才提示先升级，更早和更新的不误报', () => {
  for (const version of ['0.85.0', '0.85.2']) assert.match(outdatedPluginNote({ id: 'ue', version }), /先升级插件/)
  for (const version of ['0.84.9', '0.86.0', '0.92.0', '乱写'])
    assert.equal(outdatedPluginNote({ id: 'ue', version }), '')
  assert.equal(outdatedPluginNote({ id: 'other', version: '0.85.0' }), '')
})
