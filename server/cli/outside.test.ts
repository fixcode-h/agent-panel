import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

// store.ts 在模块顶层就算数据目录：import 之前换成临时的，不碰真正的 ~/.agent-panel
process.env.AGENT_PANEL_DATA = mkdtempSync(path.join(tmpdir(), 'outside-'))
const { outsideScope, readOutsideLedger } = await import('./outside.ts')
const { writeCliConfigJson, writeCliConfigText } = await import('./config-write.ts')

test('往 CLI 目录写要先说明是哪一种外写：没说明的、定义里没有这一种的都拒绝', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'outside-home-'))
  const file = path.join(dir, 'settings.json')
  await assert.rejects(writeCliConfigJson(file, { a: 1 }), /outsideScope/)
  await assert.rejects(writeCliConfigText(file, 'a = 1'), /outsideScope/)
  assert.ok(!existsSync(file), '被拒绝的没有落盘')
  // Claude Code 没有「它自己的设置」这一种（定义里没有 configSettings）
  assert.throws(() => outsideScope('claude', 'cli-settings', async () => {}), /没有登记/)
  assert.throws(() => outsideScope('nope', 'account', async () => {}), /没有登记/)
})

test('说明了的照常写，并记一笔账：哪个文件、哪个 CLI、哪一种', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'outside-home-'))
  const file = path.join(dir, 'models.json')
  await outsideScope('pi', 'api-config', async () => {
    await writeCliConfigJson(file, { providers: {} })
    // 同一种里再写别的文件也算
    await writeCliConfigText(path.join(dir, 'x.toml'), 'a = 1\n')
  })
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), { providers: {} })
  const ledger = await readOutsideLedger()
  assert.equal(ledger[file].cli, 'pi')
  assert.equal(ledger[file].what, 'api-config')
  assert.ok(ledger[path.join(dir, 'x.toml')])
  assert.equal(ledger[file].first, ledger[file].last)
})
