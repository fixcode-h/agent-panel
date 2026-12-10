import assert from 'node:assert/strict'
import test from 'node:test'
import { refSections } from './ref-section.ts'

const ref = (p: string) => `<span class="md-path file-ref" data-file-ref data-path="${p}">x</span>`

test('refSections：「涉及的代码」标题到下一个同级标题之间包成折叠卡片，标题后带处数', () => {
  const html = `<p>结论</p><h3>涉及的代码</h3><ul><li>${ref('a/b.ts')}</li><li>${ref('c/d.lua')}</li></ul><h2>后面</h2><p>尾</p>`
  const out = refSections(html, true)
  assert.match(
    out,
    /<details class="md-refs" open><summary>涉及的代码<small>2 处<\/small><\/summary><div class="md-refs-body"><ul>/,
  )
  assert.ok(out.endsWith('</ul></div></details><h2>后面</h2><p>尾</p>'), out)
  assert.ok(!refSections(html, false).includes(' open>'))
})

test('refSections：加粗段落写法、英文标题也认；别的标题和空节不动', () => {
  assert.match(
    refSections(`<p><strong>涉及的代码：</strong></p><ul><li>a</li></ul>`, true),
    /<details class="md-refs" open><summary>涉及的代码<\/summary>/,
  )
  assert.match(refSections(`<h3>Code references</h3><ul><li>a</li></ul>`, true), /md-refs/)
  const other = '<h3>链路</h3><ol><li>a</li></ol>'
  assert.equal(refSections(other, true), other)
  const empty = '<h3>涉及的代码</h3><h3>下一节</h3>'
  assert.equal(refSections(empty, true), empty)
})
