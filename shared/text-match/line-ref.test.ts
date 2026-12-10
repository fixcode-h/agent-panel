import assert from 'node:assert/strict'
import test from 'node:test'
import { lineLabel, splitLineRef, stripLineRef } from './line-ref.ts'

test('splitLineRef：单行、行列、行号范围、#L 写法都拆得开', () => {
  assert.deepEqual(splitLineRef('src/a.ts:42'), { path: 'src/a.ts', line: 42 })
  assert.deepEqual(splitLineRef('src/a.ts:12:5'), { path: 'src/a.ts', line: 12 })
  assert.deepEqual(splitLineRef('G:\\P\\a.cpp:577-588'), { path: 'G:\\P\\a.cpp', line: 577, endLine: 588 })
  assert.deepEqual(splitLineRef('a.lua:137–148'), { path: 'a.lua', line: 137, endLine: 148 })
  assert.deepEqual(splitLineRef('a.ts#L3-L9'), { path: 'a.ts', line: 3, endLine: 9 })
  assert.deepEqual(splitLineRef('a.ts:9-3'), { path: 'a.ts', line: 9 })
  assert.deepEqual(splitLineRef('a.ts'), { path: 'a.ts' })
})

test('stripLineRef / lineLabel', () => {
  assert.equal(stripLineRef('x/a.cpp:11-12'), 'x/a.cpp')
  assert.equal(lineLabel({ line: 11, endLine: 12 }), ':11-12')
  assert.equal(lineLabel({ line: 11 }), ':11')
  assert.equal(lineLabel({}), '')
})
