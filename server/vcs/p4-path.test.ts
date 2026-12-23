// 文件路径和 p4 参数之间的换算（server/vcs/p4-path.ts）
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { p4Esc, p4Pattern, p4Tree, p4Unesc } from './p4-path.ts'

test('转义和还原互逆；已经是 p4 写法的只补没转的，通配留着', () => {
  const name = '/ws/100% a@b#c*.txt'
  assert.equal(p4Esc(name), '/ws/100%25 a%40b%23c%2A.txt')
  assert.equal(p4Unesc(p4Esc(name)), name)
  assert.equal(p4Unesc(p4Esc('/ws/x%40.txt')), '/ws/x%40.txt', '名字里真有 %40 的不会变成 @')
  assert.equal(p4Unesc('//d/a%2ab%c0.txt'), '//d/a*b%c0.txt')
  assert.equal(p4Tree('/ws/v@2/'), '/ws/v%402/...')
  assert.equal(p4Pattern('//d/a%401.txt'), '//d/a%401.txt')
  assert.equal(p4Pattern('//d/a@1 50%.../*'), '//d/a%401 50%25.../*')
})
