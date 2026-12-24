/**
 * 技能不写 Agent 目录（ADR 0100）：「安装到 Agent」记账、更新、卸载，
 * 「整理 Agent 目录」分组。数据目录和用户目录都换成临时的：store.ts 在模块顶层就算数据目录，要在 import 之前设好
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

const home = mkdtempSync(path.join(tmpdir(), 'agent-install-'))
process.env.AGENT_PANEL_DATA = path.join(home, 'data')
process.env.HOME = home
process.env.USERPROFILE = home
// 新数据目录里 CLI 都没启用（等检测）：能装的 Agent 只列启用的，先把 Claude Code、Codex 打开
mkdirSync(path.join(home, 'data'), { recursive: true })
writeFileSync(
  path.join(home, 'data', 'settings.json'),
  JSON.stringify({ clis: { claude: { enabled: true }, codex: { enabled: true } } }),
)

const { entries } = await import('../bundled-skills.ts')
const { agentSkillRows, installToAgent, installedAgents, reconcileAgentInstalls, uninstallFromAgent } =
  await import('./agent-install.ts')
const { runAgentCleanup, scanAgentDirs } = await import('./agent-cleanup.ts')
const { trashRoot } = await import('./trash.ts')

const claudeDir = path.join(home, '.claude', 'skills')
const shared = path.join(home, '.agents', 'skills')
const put = async (dir: string, name: string, edit?: string) => {
  const e = (await entries()).find((x) => x.name === name)!
  for (const [rel, buf] of e.files) {
    mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true })
    writeFileSync(path.join(dir, rel), rel === 'SKILL.md' && edit ? edit : buf)
  }
}
const trashed = (kind: string) =>
  existsSync(path.join(trashRoot(), kind))
    ? readdirSync(path.join(trashRoot(), kind), { recursive: true }).map(String)
    : []

test('安装到 Agent：记账、不带面板补充、同名别人的进回收站、卸载也进回收站', async () => {
  // 离开面板也能用的：原样装
  const r = await installToAgent({ skill: 'coding-standards', agent: 'claude' })
  assert.equal(r.dir, path.join(claudeDir, 'coding-standards').replaceAll('\\', '/'))
  const e = (await entries()).find((x) => x.name === 'coding-standards')!
  assert.equal(
    readFileSync(path.join(claudeDir, 'coding-standards/SKILL.md'), 'utf8'),
    e.files.get('SKILL.md')!.toString(),
  )
  assert.deepEqual((await installedAgents())['coding-standards'], ['claude'])
  const rows = await agentSkillRows('coding-standards')
  assert.equal(rows.find((x) => x.agent === 'claude')?.state, 'same')
  // 有面板补充的：装出去的副本不带 panel.md，正文里没有面板工具（ADR 0107）
  await installToAgent({ skill: 'grilling', agent: 'claude' })
  assert.doesNotMatch(readFileSync(path.join(claudeDir, 'grilling/SKILL.md'), 'utf8'), /set_plan|在 Agent 面板里/)
  assert.ok(!existsSync(path.join(claudeDir, 'grilling/panel.md')))
  assert.equal((await agentSkillRows('grilling')).find((x) => x.agent === 'claude')?.state, 'same')
  // 目录里有同名别人的：先挪进回收站
  mkdirSync(path.join(claudeDir, 'systematic-debugging'), { recursive: true })
  writeFileSync(path.join(claudeDir, 'systematic-debugging/SKILL.md'), '用户自己的')
  assert.equal((await agentSkillRows('systematic-debugging')).find((x) => x.agent === 'claude')?.state, 'foreign')
  await installToAgent({ skill: 'systematic-debugging', agent: 'claude' })
  assert.ok(trashed('agent-skills').some((p) => p.endsWith('systematic-debugging')))
  // 装出去的归用户（ADR 0104）：旧版、改过的都只标出来，启动时对账不去换它
  const old = path.join(claudeDir, 'grilling/extra.md')
  writeFileSync(old, '装出去之后多出来的')
  writeFileSync(path.join(claudeDir, 'coding-standards/SKILL.md'), '我改的')
  assert.equal((await agentSkillRows('coding-standards')).find((x) => x.agent === 'claude')?.state, 'changed')
  assert.deepEqual(await reconcileAgentInstalls(), { dropped: 0 })
  assert.equal(readFileSync(path.join(claudeDir, 'coding-standards/SKILL.md'), 'utf8'), '我改的')
  assert.ok(existsSync(old), '不自动更新')
  // 用户自己把目录删了：账也删掉
  rmSync(path.join(claudeDir, 'grilling'), { recursive: true })
  assert.deepEqual(await reconcileAgentInstalls(), { dropped: 1 })
  assert.equal((await installedAgents())['grilling'], undefined)
  // 卸载：进回收站，账上没了；不是面板装的不让卸
  await uninstallFromAgent({ skill: 'coding-standards', agent: 'claude' })
  assert.ok(!existsSync(path.join(claudeDir, 'coding-standards')))
  assert.equal((await installedAgents())['coding-standards'], undefined)
  await assert.rejects(uninstallFromAgent({ skill: 'openspec', agent: 'claude' }))
})

test('装过以后停用、删掉的 Agent：照样列出来、能卸载；自己放的一份正好一样，不算面板装的', async () => {
  const { updateSettings } = await import('../settings.ts')
  const on = (enabled: boolean) =>
    updateSettings((s) => ({ ...s, clis: { ...s.clis, codex: { ...s.clis.codex, enabled } } }))
  const mine = async () => (await agentSkillRows('grilling')).filter((x) => x.recorded)
  await installToAgent({ skill: 'grilling', agent: 'codex' })
  assert.deepEqual(
    (await mine()).map((x) => [x.agent, x.state, x.off]),
    [['codex', 'same', undefined]],
  )
  await on(false)
  assert.deepEqual((await installedAgents())['grilling'], ['codex'], '左栏的颜色点')
  assert.deepEqual(
    (await mine()).map((x) => [x.agent, x.state, x.off]),
    [['codex', 'same', true]],
    '详情页和左栏一致',
  )
  await uninstallFromAgent({ skill: 'grilling', agent: 'codex' })
  assert.deepEqual(await mine(), [])
  assert.equal((await installedAgents())['grilling'], undefined)
  await on(true)
  // 用户自己拷了一份一样的：安装弹窗写已是最新，但不给「卸载」（点了只会报不是面板装的）
  await put(path.join(claudeDir, 'grilling'), 'grilling')
  const row = (await agentSkillRows('grilling')).find((x) => x.agent === 'claude')!
  assert.equal(row.recorded, false)
  rmSync(path.join(claudeDir, 'grilling'), { recursive: true })
})

test('离不开工具的技能不给单独装；工具能一起挂出去的要认得出来', async () => {
  const { listBundled, setPluginSkillSources } = await import('../bundled-skills.ts')
  const { setInstalledPlugins, setEnabledPlugins } = await import('../../shared/plugins/index.ts')
  const dir = path.join(home, 'plugins', 'demo')
  mkdirSync(path.join(dir, 'skills/tools/demo-only'), { recursive: true })
  writeFileSync(
    path.join(dir, 'skills/tools/demo-only/SKILL.md'),
    '---\nname: demo-only\ndescription: 演示\nmetadata:\n  agent-panel: panel-only\n---\n正文\n',
  )
  setPluginSkillSources([{ id: 'demo', dir, stamp: '1' }])
  const plugin = (skills: object) =>
    setInstalledPlugins([
      { id: 'demo', name: 'Demo', activation: 'global', agents: [], mount: { tools: [], skills } },
    ] as never)
  const mountable = async () => (await listBundled()).find((s) => s.name === 'demo-only')!.portability!.mountable
  plugin({})
  setEnabledPlugins({ demo: { enabled: true } } as never)
  try {
    await assert.rejects(
      installToAgent({ skill: 'demo-only', agent: 'claude' }),
      /只能在面板里用|only works in the panel/,
    )
    assert.ok(!existsSync(path.join(claudeDir, 'demo-only')))
    // 清单写明了要哪组工具：能连工具一起挂，页面不能再说「只能在面板用」
    assert.equal(await mountable(), undefined)
    plugin({ 'demo-only': { requires: ['draw'] } })
    assert.equal(await mountable(), true)
  } finally {
    setPluginSkillSources([])
  }
})

test('挂载已经带过去的技能：标成「已挂载」、不能再装一份；没勾的照样能装', async () => {
  const ledger = path.join(home, 'data/config/agent-mounts.json')
  const write = (more: object) =>
    writeFileSync(
      ledger,
      JSON.stringify({ version: 2, agents: { claude: { via: 'native', at: '', writes: [], ...more } } }),
    )
  const state = async (name: string) => (await agentSkillRows(name)).find((x) => x.agent === 'claude')!
  const under = path.join(home, 'data/mount/claude/agent-panel/skills')
  await put(path.join(under, 'lua-code-style'), 'lua-code-style')
  try {
    write({})
    const row = await state('lua-code-style')
    assert.deepEqual([row.state, row.recorded], ['mounted', false])
    assert.equal(row.path, path.join(under, 'lua-code-style').replaceAll('\\', '/'))
    await assert.rejects(installToAgent({ skill: 'lua-code-style', agent: 'claude' }), /已经挂载|already mounted/)
    assert.ok(!existsSync(path.join(claudeDir, 'lua-code-style')))
    // 没勾上的、没挂载的 Agent：照旧
    assert.equal((await state('cpp-code-style')).state, 'missing')
    assert.equal((await agentSkillRows('lua-code-style')).find((x) => x.agent === 'codex')?.state, 'missing')
    // 只有一段文字指路的旧挂法、卸到一半的：技能没有带过去
    for (const more of [{ via: 'doc' }, { leaving: true }]) {
      write(more)
      assert.equal((await state('lua-code-style')).state, 'missing')
    }
  } finally {
    rmSync(ledger, { force: true })
    rmSync(path.join(home, 'data/mount'), { recursive: true, force: true })
  }
})

test('整理 Agent 目录：面板放的没改过 / 改过 / 你装的，只移走选中的，你装的转成记账', async () => {
  await put(path.join(shared, 'workflow', 'openspec'), 'openspec') // 「部署」放的
  await put(path.join(shared, 'grilling'), 'grilling', '我改过') // 旧版自带 Skill 页放的，改过
  await put(path.join(claudeDir, 'project-vcs'), 'project-vcs') // 以前插件页按钮装的
  const found = await scanAgentDirs()
  const by = (p: string) => found.find((f) => f.path.endsWith(p))
  assert.equal(by('workflow/openspec')?.group, 'clean')
  assert.ok(by('workflow/openspec')?.readers.includes('codex'))
  assert.equal(by('.agents/skills/grilling')?.group, 'changed')
  assert.equal(by('.claude/skills/project-vcs')?.group, 'mine')
  assert.equal(by('.claude/skills/systematic-debugging'), undefined, '账上的不列')
  const r = await runAgentCleanup([by('workflow/openspec')!.path, '/etc/passwd'])
  assert.deepEqual(r.removed, [by('workflow/openspec')!.path])
  assert.ok(!existsSync(path.join(shared, 'workflow', 'openspec')))
  assert.ok(existsSync(path.join(shared, 'grilling/SKILL.md')), '没选的不动')
  assert.ok((await installedAgents())['project-vcs']?.includes('claude'), '你装的转成记账')
  assert.equal(
    (await scanAgentDirs()).some((f) => f.path.endsWith('project-vcs')),
    false,
  )
})

test('整理 Agent 目录：下线技能的旧副本也列出来能移走，对不上发布过的版本的不列', async () => {
  const sha = (s: string) => createHash('sha256').update(s).digest('hex')
  for (const [name, text] of [
    ['old-one', '第二版'],
    ['old-two', '用户自己的'],
  ]) {
    mkdirSync(path.join(shared, 'workflow', name), { recursive: true })
    writeFileSync(path.join(shared, 'workflow', name, 'SKILL.md'), text)
  }
  const found = await scanAgentDirs({
    'workflow/old-one': [{ 'SKILL.md': sha('第一版') }, { 'SKILL.md': sha('第二版') }],
    'workflow/old-two': { 'SKILL.md': sha('第一版') },
    'workflow/not-there': { 'SKILL.md': sha('第一版') },
  })
  const old = found.filter((f) => f.path.includes('/workflow/'))
  assert.deepEqual(
    old.map((f) => [f.skill, f.group]),
    [['old-one', 'clean']],
  )
  assert.ok(old[0].readers.includes('codex'))
})

test('迁移 0017：部署里勾的技能改成「每个对话都带」，部署配置清空', async () => {
  const { liftDeploySkills } = await import('../migrations/0017-deploy-skills-always.ts')
  const deploy: Record<string, unknown> = { agentsMd: 'x', skills: ['grilling', 'openspec'] }
  const hooks: Record<string, unknown> = { skills: { grilling: { on: false } } }
  assert.deepEqual(liftDeploySkills(deploy, hooks), ['grilling', 'openspec'])
  assert.deepEqual(hooks.skills, { grilling: { on: false, always: true }, openspec: { always: true } })
  assert.deepEqual(deploy.skills, [])
  assert.deepEqual(liftDeploySkills(deploy, hooks), [], '再跑一遍不动')
})
