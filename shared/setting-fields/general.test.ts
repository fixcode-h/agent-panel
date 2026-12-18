/** 「常规」页单项设置的登记：schema、输入校验、AI 白名单都从这一份推。运行：npm run test:unit */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Settings } from '../schema.ts'
import { AI_GENERAL_SETTINGS, INT_SETTINGS, INT_SETTING_KEYS, PLAIN_SETTING_KEYS, intCheck } from './general.ts'

test('登记的每一项 schema 里都有，默认值和范围按登记；访问控制和会执行的程序不给 AI', () => {
  const defaults = Settings.parse({})
  for (const k of INT_SETTING_KEYS) {
    const f = INT_SETTINGS[k]
    assert.equal(defaults[k], f.def, k)
    assert.equal(intCheck(k, String(f.min)).ok && intCheck(k, String(f.max)).ok, true, k)
    assert.equal(intCheck(k, String(f.max + 1)).ok || intCheck(k, String(f.min - 1)).ok, false, k)
    assert.equal(
      Settings.safeParse({ [k]: f.max + 1 }).success,
      'lenient' in f,
      `${k}：越界的旧值只有登记了 lenient 才退回默认`,
    )
  }
  for (const k of PLAIN_SETTING_KEYS) assert.ok(k in defaults, k)
  for (const bad of ['', ' ', '1.5', 'abc']) assert.equal(intCheck('backgroundLimit', bad).ok, false, bad)
  for (const k of ['requireToken', 'shell'] as const) assert.ok(!AI_GENERAL_SETTINGS.includes(k), k)
  assert.ok(AI_GENERAL_SETTINGS.includes('inlineFileKB') && AI_GENERAL_SETTINGS.includes('language'))
})
