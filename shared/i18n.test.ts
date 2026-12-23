import assert from 'node:assert/strict'
import { afterEach, test } from 'node:test'
import { EN } from './locales/en.ts'
import { fillText, setLang, t } from './i18n.ts'

afterEach(() => setLang('zh'))

test('英文按数量选词：1 用单数，其余用复数；中文原样', () => {
  setLang('en')
  assert.equal(t('{n} 个文件', { n: 1 }), '1 file')
  assert.equal(t('{n} 个文件', { n: 0 }), '0 files')
  assert.equal(t('{n} 个文件', { n: '1,234' }), '1,234 files')
  assert.equal(t('{n} 份，共 {size}', { n: 1, size: '2 KB' }), '1 index, 2 KB in total')
  setLang('zh')
  assert.equal(t('{n} 个文件', { n: 1 }), '1 个文件')
  assert.equal(
    fillText('{a} {b}', (k) => (k === 'a' ? 'x' : undefined)),
    'x {b}',
    '没给的变量原样留着',
  )
})

test('英文词典里按数量选词的变量，中文原文里也有', () => {
  for (const [zh, en] of Object.entries(EN))
    for (const m of en.matchAll(/\{(\w+)\|/g)) assert.ok(zh.includes(`{${m[1]}}`), `${zh} => ${en}`)
})
