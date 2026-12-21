import { test } from 'node:test'
import assert from 'node:assert/strict'
import { setLang } from './i18n.ts'
import { addRule, commandRule, editDiff, fileRule, removeRule, ruleAllowed, ruleText } from './allow-rules.ts'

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
  const rules = addRule([], commandRule('p4 submit -c 1'))
  assert.ok(ruleAllowed(rules, commandRule('git push')))
  assert.ok(!ruleAllowed(rules, 'file:src/'), '改文件另算')
  assert.equal(ruleText('command:*'), '所有命令')
})

test('旧版记下的串联命令规则（换行连起来的几段）照旧按段认、按段撤', () => {
  const rules = addRule([], 'command:p4 set\ncommand:p4 describe')
  assert.deepEqual(rules, ['command:p4 set', 'command:p4 describe'])
  assert.ok(ruleAllowed(rules, 'command:p4 describe\ncommand:p4 set'))
  assert.ok(!ruleAllowed(rules, 'command:p4 describe\ncommand:p4 submit'), '有一段没放行过就照常问')
  assert.deepEqual(addRule(rules, 'command:p4 set'), rules, '已有的不重复记')
  assert.deepEqual(removeRule(rules, 'command:p4 set\ncommand:p4 describe'), [], '撤销复合规则时每段都撤')
  assert.equal(ruleText('command:p4 set\ncommand:p4 describe'), '命令 p4 set、命令 p4 describe')
})

test('文件按所在目录、含子目录；规则只认一模一样或目录前缀', () => {
  assert.equal(fileRule('src/components/a.tsx'), 'file:src/components/')
  assert.equal(fileRule('C:\\repo\\src\\a.ts'), 'file:C:/repo/src/')
  assert.equal(fileRule('README.md'), 'file:README.md')
  const rules = ['file:src/', 'command:git status']
  assert.ok(ruleAllowed(rules, 'file:src/components/'), '子目录也算')
  assert.ok(!ruleAllowed(rules, 'file:srcx/'), '只是名字开头一样的目录不算')
  assert.ok(ruleAllowed(rules, 'command:git status'))
  assert.ok(!ruleAllowed(rules, 'command:git push'), '同一个工具的别的子命令不算')
  assert.ok(!ruleAllowed(rules, undefined), '没有规则的请求不自动允许')
})

test('规则给人看的说法', () => {
  assert.equal(ruleText('command:git status'), '命令 git status')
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
