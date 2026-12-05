import assert from 'node:assert/strict'
import test from 'node:test'
import { fnDefsIn, flagsIn, freshNames } from './structure.ts'

test('结构事实：Lua 认方法、local function、表上赋值的函数和 self 布尔成员，不认局部布尔', () => {
  const lines = [
    'function MySystem:StartRound()',
    'local function helper(a)',
    'M.OnTick = function(dt)',
    '    self.bPending = false',
    '    self.Count = 0',
    '    local bFound = true',
  ]
  assert.deepEqual(fnDefsIn('Script/a.lua', lines), ['StartRound', 'helper', 'OnTick'])
  assert.deepEqual(flagsIn('Script/a.lua', lines), ['bPending'])
})

test('结构事实：TS 认函数、箭头函数和类方法，不把 if / for 当方法；认 this 和类字段上的布尔', () => {
  const lines = [
    'export function load() {',
    'const sum = (a: number) => a',
    '  async render(x: string): Promise<void> {',
    '  if (ready) {',
    '  for (const x of xs) {',
    '    this.loading = true',
    '  private dirty = false',
    '  const local = false',
  ]
  assert.deepEqual(fnDefsIn('web/a.ts', lines), ['load', 'sum', 'render'])
  assert.deepEqual(flagsIn('web/a.ts', lines), ['loading', 'dirty'])
})

test('结构事实：C++ 实现文件认顶格的定义、不认声明和缩进里的调用；头文件只认 b 开头的布尔成员', () => {
  const cpp = [
    'void UMySubsystem::StartRound(int32 Index)',
    'static bool IsValidIndex(int32 Index)',
    'void Declared(int32 Index);',
    '    DoThing(Index);',
    'return Foo(1);',
  ]
  assert.deepEqual(fnDefsIn('Source/A/Private/A.cpp', cpp), ['StartRound', 'IsValidIndex'])
  const h = ['\tUPROPERTY() bool bWaiting = false;', '\tuint8 bSent : 1;', '\tint32 Count;', '\tvoid Start();']
  assert.deepEqual(flagsIn('Source/A/Public/A.h', h), ['bWaiting', 'bSent'])
  assert.deepEqual(fnDefsIn('Source/A/Public/A.h', h), [])
})

test('结构事实：原文里出现过的名字不算新加的，按整词比', () => {
  assert.deepEqual(freshNames(['bPending', 'bPend', 'Start'], 'self.bPending = true\nfunction M:Start()'), ['bPend'])
  assert.deepEqual(freshNames(['a'], ''), ['a'])
})

test('结构事实：认不出的文件类型不给事实', () => {
  assert.deepEqual(fnDefsIn('a.txt', ['function x()']), [])
  assert.deepEqual(flagsIn('a.go', ['x := true']), [])
})
