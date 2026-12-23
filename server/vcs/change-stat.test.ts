/** 操作前后的改动对比：P4 diff -ds 解析、相减、大量删除告警。运行：npm run test:unit */
import assert from 'node:assert/strict'
import test from 'node:test'
import { changeDelta, parseP4DiffSummary } from './change-stat.ts'
import { p4Reply } from './fixtures/p4-replies.ts'
import { bigDeletes, changeSummary } from '../../shared/vcs/change-summary.ts'

const P4_OUT = [
  '==== //depot/G/Script/DBConfigIntermediate.lua#12 - D:\\P\\Script\\DBConfigIntermediate.lua ====',
  'add 1 chunks 2 lines',
  'deleted 3 chunks 79859 lines',
  'changed 1 chunks 5 / 6 lines',
  '==== //depot/G/Script/DataEnumTypeConfig.lua#3 - D:\\P\\Script\\DataEnumTypeConfig.lua ====',
  'add 2 chunks 12 lines',
  'deleted 0 chunks 0 lines',
  'changed 0 chunks 0 / 0 lines',
].join('\n')

test('p4 diff -ds：changed 的旧行算删、新行算加；文件名里有「 - 」的、二进制的、打开了没改的都认得出是哪个文件', () => {
  const real = parseP4DiffSummary(p4Reply('diff.summary', { me: '/w' }).out)
  assert.deepEqual(Object.fromEntries(real), {
    '/w/Game/Content/Hero.uasset': { add: 0, del: 0 },
    '/w/Game/Script/main - 副本.lua': { add: 1, del: 1 },
    '/w/Game/Source/Hero.cpp': { add: 2, del: 1 },
    '/w/Game/Source/Hero.h': { add: 0, del: 0 },
    '/w/Game/Source/Win.cpp': { add: 1, del: 1 },
  })
  const s = parseP4DiffSummary(P4_OUT)
  assert.deepEqual(s.get('D:\\P\\Script\\DBConfigIntermediate.lua'), { add: 8, del: 79864 })
  assert.deepEqual(s.get('D:\\P\\Script\\DataEnumTypeConfig.lua'), { add: 12, del: 0 })
})

test('只算这次新增的改动；整份被清空的文件告警', () => {
  const before = new Map([
    ['D:\\P\\Script\\DataEnumTypeConfig.lua', { add: 2, del: 0 }],
    ['D:\\P\\Old.lua', { add: 1, del: 1 }],
  ])
  const d = changeDelta(before, parseP4DiffSummary(P4_OUT))
  assert.deepEqual(d, [
    { file: 'D:\\P\\Script\\DBConfigIntermediate.lua', add: 8, del: 79864 },
    { file: 'D:\\P\\Script\\DataEnumTypeConfig.lua', add: 10, del: 0 },
  ])
  assert.equal(bigDeletes(d).length, 1)
  const text = changeSummary(d)
  assert.match(text, /DBConfigIntermediate\.lua（\+8 −79864）/)
  assert.match(text, /【注意】.*DBConfigIntermediate\.lua 一次删掉了大量内容.*还原它并告诉用户/)
  assert.equal(changeSummary([]), '')
  assert.doesNotMatch(changeSummary([{ file: 'a.lua', add: 600, del: 700 }]), /注意/)
  // 改动变少（之前改的被撤回一部分）不写成「+0 −0」
  const shrunk = changeDelta(new Map([['a.cpp', { add: 5, del: 2 }]]), new Map([['a.cpp', { add: 3, del: 1 }]]))
  assert.equal(changeSummary(shrunk), '这次运行改了：a.cpp（撤回了之前的部分改动）')
})
