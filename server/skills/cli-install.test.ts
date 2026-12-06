import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'

// 装完会记账（数据目录 config/agent-installs.json）：数据目录换成临时的，store.ts 在模块顶层就算好，要在 import 之前设
process.env.AGENT_PANEL_DATA = mkdtempSync(path.join(os.tmpdir(), 'cli-skill-data-'))
const { cliSkillState, installSkillToCli } = await import('./cli-install.ts')

test('技能装进 CLI 的用户级技能目录：没装、一样、改过', async () => {
  const home = mkdtempSync(path.join(os.tmpdir(), 'cli-skill-'))
  const prev = process.env.HOME
  const prevProfile = process.env.USERPROFILE
  process.env.HOME = home
  process.env.USERPROFILE = home
  try {
    const src = path.join(home, 'src', 'demo')
    mkdirSync(path.join(src, 'refs'), { recursive: true })
    writeFileSync(path.join(src, 'SKILL.md'), '---\nname: demo\n---\n')
    writeFileSync(path.join(src, 'refs', 'a.md'), 'a')
    assert.equal(await cliSkillState('claude', 'demo', src), 'missing')
    const dir = await installSkillToCli('claude', 'demo', src)
    assert.equal(readFileSync(path.join(dir, 'refs', 'a.md'), 'utf8'), 'a')
    assert.equal(await cliSkillState('claude', 'demo', src), 'same')
    writeFileSync(path.join(src, 'refs', 'a.md'), 'b')
    assert.equal(await cliSkillState('claude', 'demo', src), 'changed')
    await assert.rejects(installSkillToCli('claude', '../x', src))
  } finally {
    process.env.HOME = prev
    process.env.USERPROFILE = prevProfile
  }
})
