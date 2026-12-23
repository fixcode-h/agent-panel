// 查教训：默认一条一行（编号、标题、规则第一句），按编号展开全文；命中太多时只列标题
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { briefText, fullText, lessonsOf, readShards } from './lessons.mjs'

const shard = {
  name: 'data.md',
  globs: ['server/**'],
  body: [
    '# 数据',
    '',
    '## 先写临时文件再改名',
    '',
    '- 规则：存盘走 writeTextAtomic；不直接 writeFile。读的时候不用管。',
    '- 起因：某次断电后文件只剩一半。',
    '- 防线：人工。',
    '',
    '## 迁移只跑一次',
    '',
    `- 规则：${'很长'.repeat(60)}。`,
    '- 规则：第二条。',
  ].join('\n'),
}

test('默认一条一行：编号、标题、规则第一句；起因不带；太长的截断', () => {
  const out = briefText([shard])
  assert.match(out, /^2 条相关的教训/)
  assert.ok(out.includes('- data#1 先写临时文件再改名 — 存盘走 writeTextAtomic\n'))
  assert.ok(!out.includes('断电'))
  assert.match(out, /- data#2 迁移只跑一次 — (很长)+.?…（另有 1 条规则）$/, '只露第一条时说还有')
})

test('按编号给全文，带不带 .md 都认；没有的编号说一声', () => {
  assert.match(fullText(['data#1'], [shard]), /起因：某次断电后文件只剩一半/)
  assert.equal(fullText(['data.md#1'], [shard]), fullText(['data#1'], [shard]))
  assert.match(fullText(['data#9'], [shard]), /没有 data#9 这一条/)
})

test('命中太多时（一次改了一大片）只列标题，不带规则那一句', () => {
  const many = {
    ...shard,
    body: Array.from({ length: 61 }, (_, i) => `## 第 ${i} 条\n\n- 规则：照做就行。`).join('\n\n'),
  }
  const out = briefText([many])
  assert.match(out, /每条只写了标题。/)
  assert.ok(!out.includes('照做就行'))
  assert.equal(lessonsOf(many).length, 61)
})

test('仓库里现有的教训每条都取得到标题和规则', () => {
  for (const s of readShards()) for (const x of lessonsOf(s)) assert.ok(x.title && x.rule, x.id)
})
