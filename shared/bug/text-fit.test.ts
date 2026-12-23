import assert from 'node:assert/strict'
import test from 'node:test'
import { actualText, fitOutput, locateMark } from './text-fit.ts'

/** 抄的原文差在格式上时换成实际的写法；差在内容上的照旧对不上（报告 B4，2026-12-23） */

test('只差空白、大小写：换成实际的写法；符号、值不一样的不认', () => {
  const line = '  if (retries  <  max) return wait( ms )'
  assert.equal(actualText(line, 'retries < max'), 'retries  <  max')
  assert.equal(actualText(line, 'wait(ms)'), 'wait( ms )')
  assert.equal(actualText(line, 'retries <= max'), '', '抄错了符号：是看错代码，不是格式问题')
  assert.equal(actualText(line, 'Retries < max'), '', '代码区分大小写')
  assert.equal(actualText('Z=-3.5 X=1', 'z=-3.5', true), 'Z=-3.5', '日志里的关键值不分大小写')
  assert.equal(actualText('abc', 'a b c'), '', '词中间本来没有空白的不算一样')
  assert.equal(actualText('x', '  '), '')
})

test('代码标记：附近找、省略号取最长一段、整个文件只有一处的多远都认、有几处的取近的', () => {
  const lines = Array.from({ length: 200 }, (_, i) => `const row${i + 1} = 0`)
  lines[149] = 'const total = items.reduce((sum, x) => sum + x.price, 0)'
  lines[20] = 'save(total)'
  lines[120] = 'save(total)'
  assert.deepEqual(locateMark(lines, 152, 'items.reduce('), { line: 150, text: 'items.reduce(' })
  assert.deepEqual(locateMark(lines, 5, 'items.reduce((sum, x)')?.line, 150, '整个文件只有这一处')
  assert.deepEqual(locateMark(lines, 150, 'items.reduce((sum, x) => sum … 0)'), {
    line: 150,
    text: 'items.reduce((sum, x) => sum',
  })
  assert.equal(locateMark(lines, 60, 'save(total)')?.line, 21, '两处都有：取近的')
  assert.equal(locateMark([...lines, 'save(total)'], 199, 'save(total)')?.line, 201)
  assert.equal(locateMark(lines, 190, 'save(total)'), undefined, '有几处又都太远：认不准，退回')
  assert.equal(locateMark(lines, 100, 'total'), undefined, '太短的字只在附近找')
  assert.equal(locateMark(lines, 150, 'items.map('), undefined)
})

test('命令输出：搜索命令打的行号前缀不算，几行都要在同一次输出里；结尾补了字的截到对得上的地方', () => {
  const grep = ['src/a.log:12:[排查] L1 max=30', 'src/a.log:13:[排查] L2 retries=3', 'src/a.log:20:done'].join('\n')
  const cat = '    12→[排查] L1 max=30\n    13→[排查] L2 retries=3'
  const both = '[排查] L1 max=30\n[排查] L2 retries=3'
  assert.deepEqual(fitOutput(both, [grep]), { text: both, cut: false })
  assert.deepEqual(fitOutput(both, [cat]), { text: both, cut: false })
  assert.deepEqual(fitOutput('[排查] L1 max=30\ndone', [grep]), { text: '[排查] L1 max=30\ndone', cut: false })
  assert.equal(fitOutput('done\n[排查] L1 max=30', [grep]), undefined, '顺序反了的不认')
  assert.equal(fitOutput(both, ['[排查] L1 max=30', '[排查] L2 retries=3']), undefined, '拼了两次输出的不认')
  assert.equal(fitOutput('[排查] L1 max=3', [grep])?.text, '[排查] L1 max=3', '一行里的一段照样认')
  assert.equal(fitOutput('[排查] L1 max=99', [grep]), undefined, '值改了的不认')
  const json = '{"name":"cart","items":[{"id":1,"price":12.5},{"id":2,"pri'
  assert.equal(fitOutput(`${json}ce":0,"note":"后面全是自己补的内容"}]}`, [json]), undefined, '补上去的太多')
  assert.deepEqual(fitOutput(`${json}"}]}`, [json]), { text: json, cut: true })
})
