import { test } from 'node:test'
import assert from 'node:assert/strict'
import { p4ReviewDiff } from './p4-review-diff.ts'
import type { P4Run } from './p4-split.ts'
import { p4Reply } from './vcs/fixtures/p4-replies.ts'

test('P4 评审差异：p4 diff -du 的结果交给评审，差异里没有的、二进制的另列；名字带 @ 的转义了再问', async () => {
  const calls: string[][] = []
  const run: P4Run = async (args) => {
    calls.push(args)
    return p4Reply('diff')
  }
  const files = ['Source/Hero.cpp', 'Source/Win.cpp', 'Content/Hero.uasset', 'Source/New@1.cpp']
  const d = await p4ReviewDiff('/me/Game', files, run)
  assert.deepEqual(calls[0], ['diff', '-du10', ...files.slice(0, 3), 'Source/New%401.cpp'])
  assert.equal(d.snapshot, '')
  assert.match(d.diff, /^\+int Sp = 30;$/m)
  assert.match(d.stat, /^\/\/depot\/main\/Game\/Source\/Hero\.cpp$/m)
  // 二进制只有一句 files differ，不能当成差异里有
  assert.match(d.stat, /不在差异里.*\nContent\/Hero\.uasset\nSource\/New@1\.cpp$/)
})

test('P4 评审差异：没有文件时不跑 p4，也没有改动', async () => {
  const d = await p4ReviewDiff('/ws', [], async () => assert.fail('不该跑 p4'))
  assert.equal(d.stat, '')
})

test('P4 评审差异：p4 跑不起来时只列文件，不报错', async () => {
  const d = await p4ReviewDiff('/ws', ['src/a.lua'], async () => ({ ok: false, out: '', err: 'p4 启动失败' }))
  assert.equal(d.diff, '')
  assert.match(d.stat, /src\/a\.lua/)
})
