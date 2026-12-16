import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

// store.ts 在模块顶层就算数据目录：import 之前换成临时的，不碰真正的 ~/.agent-panel
process.env.AGENT_PANEL_DATA = mkdtempSync(path.join(tmpdir(), 'outside-cleanup-'))
const home = mkdtempSync(path.join(tmpdir(), 'outside-cleanup-home-'))
process.env.HOME = home
process.env.USERPROFILE = home
delete process.env.CODEX_HOME
const { cleanupReport, cleanupSeen, dropTrustSections, runOutsideCleanup } = await import('./outside-cleanup.ts')

// 真的 Codex 0.178 用 config/batchWrite 写出来的样子
const CONFIG = [
  'model = "gpt-5"',
  '',
  '[projects."/x"]',
  'trust_level = "trusted"',
  '',
  '[hooks.state."/<session-flags>/config.toml:pre_tool_use:0:0"]',
  'trusted_hash = "sha256:06"',
  '',
  '[hooks.state."/home/me/.codex/config.toml:stop:0:0"]',
  'trusted_hash = "sha256:user"',
  '',
  '[hooks.state."/<session-flags>/config.toml:stop:0:0"]',
  'trusted_hash = "sha256:7c"',
  '',
].join('\n')

test('只删面板写的钩子信任：来自启动参数的那几条；用户自己信任的钩子和别的配置原样留着', () => {
  const r = dropTrustSections(CONFIG, 'hooks.state', '/<session-flags>/')
  assert.equal(r.dropped, 2)
  assert.equal(
    r.text,
    [
      'model = "gpt-5"',
      '',
      '[projects."/x"]',
      'trust_level = "trusted"',
      '',
      '[hooks.state."/home/me/.codex/config.toml:stop:0:0"]',
      'trusted_hash = "sha256:user"',
      '',
    ].join('\n'),
  )
  // 小节里还有别的键：不是面板写的样子，不动；没有要删的原文不变
  const odd = '[hooks.state."/<session-flags>/config.toml:stop:0:0"]\ntrusted_hash = "x"\nenabled = false\n'
  assert.deepEqual(dropTrustSections(odd, 'hooks.state', '/<session-flags>/'), { text: odd, dropped: 0 })
})

test('每一步只跑一次，清了什么进报告，用户看过就不再提示', async () => {
  const file = path.join(home, '.codex/config.toml')
  mkdirSync(path.dirname(file), { recursive: true })
  writeFileSync(file, CONFIG)
  let runs = 0
  const docs = async () => {
    runs++
    return [{ kind: 'global-doc' as const, path: '/h/.claude/CLAUDE.md', result: 'restored' as const }]
  }
  await runOutsideCleanup({ 'global-doc-1': docs })
  assert.ok(!readFileSync(file, 'utf8').includes('session-flags'))
  assert.ok(readFileSync(file, 'utf8').includes('sha256:user'))
  assert.deepEqual(await cleanupReport(), [
    { kind: 'hook-trust', path: file, result: 'removed', count: 2 },
    { kind: 'global-doc', path: '/h/.claude/CLAUDE.md', result: 'restored' },
  ])
  // 再跑：做过的步骤不重做（用户之后自己在终端里信任的不会被删）
  writeFileSync(file, CONFIG)
  await runOutsideCleanup({ 'global-doc-1': docs })
  assert.equal(runs, 1)
  assert.equal(readFileSync(file, 'utf8'), CONFIG)
  await cleanupSeen()
  assert.deepEqual(await cleanupReport(), [])
  assert.ok(existsSync(file))
})
