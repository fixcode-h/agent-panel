/**
 * 挂载时遇上以前「安装到 Agent」装过的同名技能：没改过的移走，改过的、用户自己的留着，面板自己挂上去的不算。
 * 数据目录和用户目录都换成临时的：store.ts 在模块顶层就算数据目录，要在 import 之前设好
 */
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'

const home = mkdtempSync(path.join(tmpdir(), 'mount-conflicts-'))
process.on('exit', () => rmSync(home, { recursive: true, force: true }))
process.env.AGENT_PANEL_DATA = path.join(home, 'data')
process.env.HOME = home
process.env.USERPROFILE = home
for (const k of ['CLAUDE_CONFIG_DIR', 'CODEX_HOME', 'PI_CODING_AGENT_DIR']) delete process.env[k]

const { entries } = await import('../bundled-skills.ts')
const { installToAgent, recordedInstalls } = await import('../skills/agent-install.ts')
const { scanAgentDirs } = await import('../skills/agent-cleanup.ts')
const { trashRoot } = await import('../skills/trash.ts')
const { clearSame, installConflicts } = await import('./conflicts.ts')
const { fromMount } = await import('./mounted.ts')

const shared = path.join(home, '.agents/skills')
const at = (...p: string[]) => path.join(shared, ...p).replaceAll('\\', '/')
/** 原样放一份自带技能 */
const put = async (dir: string, name: string) => {
  const e = (await entries()).find((x) => x.name === name)!
  for (const [rel, buf] of e.files) {
    mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true })
    writeFileSync(path.join(dir, rel), buf)
  }
  return e
}
const mine = (dir: string, text = '用户自己的') => {
  mkdirSync(dir, { recursive: true })
  writeFileSync(path.join(dir, 'SKILL.md'), text)
}

test('没改过的移进回收站、忘掉安装记录；改过的和用户自己放的留着', async () => {
  await installToAgent({ skill: 'coding-standards', agent: 'codex' })
  await installToAgent({ skill: 'project-testing', agent: 'codex' })
  writeFileSync(at('project-testing/SKILL.md'), '我改过')
  mine(at('grilling'))
  // 更早的「部署」按分类放的一份，没有记账，和这一版一样
  const { category } = (await entries()).find((e) => e.name === 'project-vcs')!
  await put(at(category, 'project-vcs'), 'project-vcs')
  // 用户自己建的链接：内容一样也是他的
  await put(path.join(home, 'work/lua-code-style'), 'lua-code-style')
  symlinkSync(path.join(home, 'work/lua-code-style'), at('lua-code-style'), 'junction')

  const names = ['coding-standards', 'project-testing', 'grilling', 'project-vcs', 'lua-code-style', 'cpp-code-style']
  const found = await installConflicts('codex', names)
  assert.deepEqual(
    found.map((c) => [c.skill, c.state, c.path]),
    [
      ['coding-standards', 'same', at('coding-standards')],
      ['project-testing', 'changed', at('project-testing')],
      ['grilling', 'changed', at('grilling')],
      ['project-vcs', 'same', at(category, 'project-vcs')],
      ['lua-code-style', 'changed', at('lua-code-style')],
    ],
  )
  // Claude Code 不读那个目录
  assert.deepEqual(await installConflicts('claude', names), [])

  await clearSame('codex', found)
  assert.equal(existsSync(at('coding-standards')), false)
  assert.equal(existsSync(at(category)), false, '移空了的分类目录一起收走')
  const day = new Date().toISOString().slice(0, 10)
  assert.ok(existsSync(path.join(trashRoot(), 'agent-skills', day, 'coding-standards/SKILL.md')))
  assert.equal(readFileSync(at('project-testing/SKILL.md'), 'utf8'), '我改过')
  assert.equal(readFileSync(at('grilling/SKILL.md'), 'utf8'), '用户自己的')
  assert.ok(existsSync(at('lua-code-style/SKILL.md')))
  assert.deepEqual(
    (await recordedInstalls()).map((r) => r.skill),
    ['project-testing'],
  )
})

test('列出来之后又改了的不移走', async () => {
  await installToAgent({ skill: 'coding-standards', agent: 'codex' })
  const found = await installConflicts('codex', ['coding-standards'])
  writeFileSync(at('coding-standards/SKILL.md'), '刚改的')
  await clearSame('codex', found)
  assert.equal(readFileSync(at('coding-standards/SKILL.md'), 'utf8'), '刚改的')
  assert.equal((await recordedInstalls()).filter((r) => r.skill === 'coding-standards').length, 1)
})

test('面板自己挂上去的链接不算冲突，扫描 Agent 自己的技能时也不列', async () => {
  const { listSkills } = await import('../cli/extras.ts')
  const mounted = path.join(home, 'data/mount/codex/skills')
  await put(path.join(mounted, 'cpp-code-style'), 'cpp-code-style')
  symlinkSync(mounted, at('agent-panel'), 'junction')
  assert.deepEqual(await installConflicts('codex', ['cpp-code-style']), [])
  assert.equal(
    (await scanAgentDirs()).some((f) => f.path.includes('/agent-panel/')),
    false,
  )
  // Codex 的清单是它自己报的：可能是链接下面的路径，也可能已经换成真实位置。用户自己就叫 agent-panel 的技能照列
  assert.equal(fromMount(at('agent-panel/cpp-code-style/SKILL.md')), true)
  assert.equal(fromMount(path.join(mounted, 'cpp-code-style/SKILL.md')), true)
  assert.equal(fromMount(at('agent-panel/SKILL.md')), false)
  // Claude Code 装的插件里带的技能：面板挂上去的那个插件不是用户装的
  mine(path.join(home, '.claude/plugins/marketplaces/team/tools/skills/review'), '---\nname: review\n---\n')
  mine(path.join(home, '.claude/plugins/marketplaces/agent-panel/agent-panel/skills/grilling'))
  assert.deepEqual(
    (await listSkills('claude', '')).map((s) => s.name),
    ['review'],
  )
})
