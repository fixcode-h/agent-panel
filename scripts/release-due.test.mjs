// scripts/release-due.mjs 的测试：合并到主干就出，旧提交不能盖掉后来发的；release.yml 里不许再有定时
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { contains, releaseDue } from './release-due.mjs'

for (const k of Object.keys(process.env)) if (k.startsWith('GIT_')) delete process.env[k]

test('合并到主干就出；最新正式版里已经有这个提交的不再出，查不到照出，手动运行一定出', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'release-due-'))
  const git = (...args) =>
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd: dir })
      .toString()
      .trim()
  const commit = () => {
    git('commit', '-q', '--allow-empty', '-m', 'x')
    return git('rev-parse', 'HEAD')
  }
  try {
    git('init', '-q', '-b', 'main')
    const [a, b] = [commit(), commit()]
    const due = (event, released, head) => releaseDue({ event, inLatest: contains(dir, released, head) }).due
    assert.equal(due('push', a, b), true)
    assert.equal(due('push', b, a), false, '检查得慢的旧提交')
    assert.equal(due('push', b, b), false)
    assert.equal(due('push', '', b), true, '查不到最新正式版')
    assert.equal(due('push', 'c'.repeat(40), b), true, '本地没有那个提交')
    assert.equal(due('workflow_dispatch', b, b), true)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('出包不定时：release.yml 只在合并到主干和手动运行时触发', () => {
  const yml = readFileSync(new URL('../.github/workflows/release.yml', import.meta.url), 'utf8')
  const on = yml.slice(yml.indexOf('\non:'), yml.indexOf('\npermissions:'))
  assert.match(on, /push:\n\s+branches: \[main\]/)
  assert.doesNotMatch(on, /schedule|cron/)
})
