import assert from 'node:assert/strict'
import test from 'node:test'
import { Settings } from '../settings-schema.ts'
import { SettingsPatch, diffPatch, mergePatch, sameValue } from './patch.ts'

test('合并规则：对象按键逐层合并，数组和值整个替换，null 去掉这个键', () => {
  const base = {
    a: 1,
    look: { size: 14, md: { h1: { gap: 2 }, h2: { gap: 1 } } },
    list: [1, 2],
    env: { A: 'x', B: 'y' },
  }
  assert.deepEqual(mergePatch(base, { look: { size: 15 } }), { ...base, look: { ...base.look, size: 15 } })
  assert.deepEqual(mergePatch(base, { list: [3] }), { ...base, list: [3] })
  assert.deepEqual(mergePatch(base, { env: { A: null, C: 'z' } }), { ...base, env: { B: 'y', C: 'z' } })
  assert.deepEqual(mergePatch(base, { look: { md: { h1: null } } }), {
    ...base,
    look: { size: 14, md: { h2: { gap: 1 } } },
  })
  // 原来没有的一层：里面的 null 不能存下来
  assert.deepEqual(mergePatch({}, { env: { A: null, B: '1' } }), { env: { B: '1' } })
  // 没给和给了 undefined 一样：不动
  assert.deepEqual(mergePatch(base, { a: undefined }), base)
  assert.equal(base.look.size, 14, '不改传进来的对象')
})

test('算差：合回去就是新的一份，没变时是空的；真实的设置来回一遍', () => {
  const from = Settings.parse({
    clis: { codex: { enabled: true, env: [{ key: 'A', value: '1' }] }, pi: {} },
    grantRemember: { shell: true },
    appearance: { fontSize: 15, markdown: { h1: { size: 2 }, code: { color: 'blue' } } },
  })
  const to = structuredClone(from)
  to.clis.codex.env = []
  delete to.clis.pi
  to.grantRemember = {}
  delete to.appearance.markdown.h1
  to.cliOrder = ['codex']
  to.language = 'en'
  const patch = diffPatch(from, to)
  assert.deepEqual(patch, {
    clis: { codex: { env: [] }, pi: null },
    grantRemember: { shell: null },
    appearance: { markdown: { h1: null } },
    cliOrder: ['codex'],
    language: 'en',
  })
  assert.deepEqual(Settings.parse(mergePatch(from, patch)), to)
  assert.deepEqual(diffPatch(from, structuredClone(from)), {})
  // 值和对象之间换（自定义颜色：主题色名 ↔ 浅色深色各一个）
  assert.deepEqual(diffPatch({ c: 'blue' }, { c: { light: '#000000' } }), { c: { light: '#000000' } })
  assert.deepEqual(diffPatch({ c: { light: '#000000' } }, { c: 'blue' }), { c: 'blue' })
})

test('比较不看键的先后，数组看先后；请求体里不认得的、不归这里改的字段报错', () => {
  assert.ok(sameValue({ a: 1, b: [{ x: 1, y: 2 }] }, { b: [{ y: 2, x: 1 }], a: 1, c: undefined }))
  assert.ok(!sameValue([1, 2], [2, 1]))
  assert.ok(SettingsPatch.safeParse({ appearance: { fontSize: 15 }, userName: null }).success)
  for (const body of [{ nope: 1 }, { plugins: {} }, { defaultsVersion: 1 }, [], 'x', null])
    assert.ok(!SettingsPatch.safeParse(body).success, JSON.stringify(body))
})
