/**
 * 按版本管理认分支（用户 2026-12-02）：P4 stream、SVN 相对地址里认出分支名。
 * 运行：npm run test:unit
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import { branchOfStream, branchOfSvnUrl } from './branch-probe.ts'

test('P4：stream 取最后一段，没有 stream 时认不出', () => {
  assert.equal(branchOfStream('//Proj/Dev-Feature'), 'Dev-Feature')
  assert.equal(branchOfStream(''), undefined)
})

test('SVN：branches / tags 下的名字，trunk 就是 trunk，认不出返回 undefined', () => {
  assert.equal(branchOfSvnUrl('^/branches/dev/Game'), 'dev')
  assert.equal(branchOfSvnUrl('^/tags/v1.2'), 'v1.2')
  assert.equal(branchOfSvnUrl('^/trunk/Game'), 'trunk')
  assert.equal(branchOfSvnUrl('^/trunk'), 'trunk')
  assert.equal(branchOfSvnUrl('^/Game'), undefined)
})

test('问过就记住：同一个项目不反复起 p4', async () => {
  const { setBranchProbe, vcsBranchName } = await import('./branch-probe.ts')
  let n = 0
  setBranchProbe(async () => {
    n++
    return 'Dev'
  })
  try {
    assert.equal(await vcsBranchName('/w/Game', 'p4'), 'Dev')
    assert.equal(await vcsBranchName('/w/Game', 'p4'), 'Dev')
    assert.equal(n, 1)
  } finally {
    setBranchProbe()
  }
})
