// scripts/release-reuse-check.mjs 的测试：宁可多检查一遍，也不能把没检查过的代码放去出包
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { findReusableCheck } from './release-reuse-check.mjs'

const HEAD = 'a'.repeat(40)
const MAIN = 'b'.repeat(40)
const DEV = 'c'.repeat(40)
const RUN = { id: 7, head_sha: DEV, head_branch: 'dev', event: 'push', conclusion: 'success' }

/** 假的 git 和 gh：默认是「内容一样、dev 检查通过、编过托盘」的正常合并 */
function env({
  parents = [MAIN, DEV],
  trees = {},
  runs = [RUN],
  artifacts = [{ name: 'tray' }],
  ghFails = false,
} = {}) {
  const ok = (stdout) => ({ status: 0, stdout })
  return (cmd, args) => {
    if (cmd === 'git' && args[0] === 'rev-list') return ok([HEAD, ...parents].join(' ') + '\n')
    if (cmd === 'git') return ok(trees[args[1].slice(0, 40)] ?? 'same-tree')
    if (ghFails) return { status: 1, stdout: '', stderr: 'HTTP 502' }
    return ok(JSON.stringify(args[1].includes('/artifacts') ? { artifacts } : { workflow_runs: runs }))
  }
}
const check = (over) => findReusableCheck({ repo: 'o/r', exec: env(over) })

test('dev 已经检查通过、合并后内容一样：跳过检查，托盘用那次的产物', () => {
  const r = check()
  assert.equal(r.reuse, true)
  assert.equal(r.trayRun, '7')
})

test('dev 那次没编托盘或产物过期：照样跳过检查，但托盘要补编', () => {
  assert.deepEqual([check({ artifacts: [] }).reuse, check({ artifacts: [] }).trayRun], [true, ''])
  assert.equal(check({ artifacts: [{ name: 'tray', expired: true }] }).trayRun, '')
})

test('只要有一条对不上就完整检查', () => {
  const cases = {
    直接推到主干的普通提交: { parents: [MAIN] },
    合并时主干上另有改动: { trees: { [HEAD]: 'other-tree' } },
    没有检查记录: { runs: [] },
    检查没过: { runs: [{ ...RUN, conclusion: 'failure' }] },
    检查还没跑完: { runs: [{ ...RUN, conclusion: null }] },
    是别的提交的检查: { runs: [{ ...RUN, head_sha: MAIN }] },
    不是推送到_dev_的检查: { runs: [{ ...RUN, head_branch: 'x' }] },
    接口出错: { ghFails: true },
  }
  for (const [name, over] of Object.entries(cases)) assert.equal(check(over).reuse, false, name)
})
