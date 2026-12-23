/**
 * 查找按目标分类（用户 2026-11-27 定）：C++（项目和引擎）先走 VS、Lua 先走 IDEA、其他文件只走面板、看不出的先走面板。
 * 运行：npm run test:unit
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import { categoryOf, findCategory } from './categories.ts'
import { findRequestOf, missingLang } from './request.ts'

test('按扩展名认：代码归 C++ / Lua，别的扩展名都归其他文件', () => {
  assert.equal(categoryOf({ query: 'Foo', exts: ['lua'], dirs: [] }), 'lua')
  assert.equal(categoryOf({ query: 'Foo', exts: ['h', 'cpp'], dirs: [] }), 'cpp')
  assert.equal(categoryOf({ query: 'Foo', exts: ['json'], dirs: [] }), 'data')
  assert.equal(categoryOf({ query: 'Foo', exts: ['py'], dirs: [] }), 'data')
  assert.equal(categoryOf({ query: 'Foo', exts: [], dirs: [] }), 'other')
})

test('引擎目录（工作目录外的绝对路径）算 C++；脚本目录算 Lua；名字写法兜底', () => {
  assert.equal(categoryOf({ query: 'Foo', exts: [], dirs: ['C:/UE_5.4/Engine/Source/Runtime'] }), 'cpp')
  assert.equal(categoryOf({ query: 'Foo', exts: [], dirs: ['Source/Game'] }), 'cpp')
  assert.equal(categoryOf({ query: 'Foo', exts: [], dirs: ['Content/Script/UI'] }), 'lua')
  assert.equal(categoryOf({ query: 'A::B', exts: [], dirs: [] }), 'cpp')
  assert.equal(categoryOf({ query: 'A:B', exts: [], dirs: [] }), 'lua')
})

test('find 工具：lang 可以写 data；include / members 看不出时按 C++', () => {
  const a = findRequestOf('text', { query: 'x', lang: 'data' })
  assert.ok(typeof a !== 'string' && a.lang === 'data')
  const b = findRequestOf('members', { query: 'Foo' })
  assert.ok(typeof b !== 'string' && b.lang === 'cpp')
  const c = findRequestOf('refs', { query: 'Foo' })
  assert.ok(typeof c !== 'string' && c.lang === 'other' && findCategory(c.lang).order === 'panel-first')
})

test('find 找代码要写 lang（用户 2026-11-27）：常见叫法也认；没写又推不出时退回并说清怎么写，按原文搜不退', () => {
  const lang = (v: string) => {
    const r = findRequestOf('symbol', { query: 'Foo', lang: v })
    return typeof r === 'string' ? r : r.lang
  }
  assert.equal(lang('lua'), 'lua')
  assert.equal(lang('C++'), 'cpp')
  assert.equal(lang('json'), 'data')
  const bare = findRequestOf('symbol', { query: 'lt_BW_InteractingCondition_UIAction_Angle' })
  assert.ok(typeof bare !== 'string')
  assert.match(missingLang(bare), /lang=lua/)
  const typed = findRequestOf('symbol', { query: 'lt_BW_InteractingCondition_UIAction_Angle', lang: 'lua' })
  assert.ok(typeof typed !== 'string' && missingLang(typed) === '' && findCategory(typed.lang).order === 'specialist')
  const text = findRequestOf('text', { query: 'x' })
  assert.ok(typeof text !== 'string' && missingLang(text) === '', '按原文搜看不出类型也照常走面板')
  const inferred = findRequestOf('refs', { query: 'M:OnInit' })
  assert.ok(typeof inferred !== 'string' && missingLang(inferred) === '', '写法看得出是 Lua 的不退')
})
