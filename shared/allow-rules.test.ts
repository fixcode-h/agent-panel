import { test } from 'node:test'
import assert from 'node:assert/strict'
import { setLang } from './i18n.ts'
import { commandRule, editDiff, fileRule, ruleText } from './allow-rules.ts'

setLang('zh')

test('命令卡勾上「本对话不再询问」就是这个对话里所有命令都不问（用户 2026-12-21）', () => {
  for (const cmd of [
    'git status',
    'rm -rf dist',
    'for p in a b; do p4 fstat "$p"; done',
    "$env:P4IGNORE = '.p4ignore'; p4 opened",
  ])
    assert.equal(commandRule(cmd), 'command:*', cmd)
  assert.equal(commandRule('  '), '')
  assert.equal(ruleText('command:*'), '所有命令')
})

test('文件的规则键按所在目录，只有文件名时按文件本身', () => {
  assert.equal(fileRule('src/components/a.tsx'), 'file:src/components/')
  assert.equal(fileRule('C:\\repo\\src\\a.ts'), 'file:C:/repo/src/')
  assert.equal(fileRule('README.md'), 'file:README.md')
})

test('规则给人看的说法', () => {
  assert.equal(ruleText('command:git status'), '命令 git status', '旧版记下的规则在对话设置里照旧能看懂')
  assert.equal(ruleText('command:p4 set\ncommand:p4 describe'), '命令 p4 set、命令 p4 describe')
  assert.equal(ruleText('file:src/'), '目录 src/ 里的文件')
  assert.equal(ruleText('file:README.md'), '文件 README.md')
  assert.equal(ruleText('tool:WebFetch'), '工具 WebFetch')
})

test('改文件请求的差异：替换的原文是删除行、新文是新增行，太长截断', () => {
  const d = editDiff('a.ts', [{ old: 'x = 1\ny = 2\n', new: 'x = 3\n' }])
  assert.deepEqual(d.split('\n'), ['--- a/a.ts', '+++ b/a.ts', '@@', '-x = 1', '-y = 2', '+x = 3'])
  const big = editDiff('b.ts', [{ old: '', new: Array.from({ length: 500 }, (_, i) => `l${i}`).join('\n') }])
  const lines = big.split('\n')
  assert.equal(lines.length, 301)
  assert.match(lines.at(-1)!, /还有 \d+ 行没显示/)
})
