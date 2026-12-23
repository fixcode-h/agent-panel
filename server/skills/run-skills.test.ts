import { test } from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

// 数据目录和用户目录都换成临时的：store.ts 在模块顶层就算数据目录，不能碰真正的 ~/.agent-panel 和 ~/.claude
const home = mkdtempSync(path.join(tmpdir(), 'run-skills-home-'))
process.env.AGENT_PANEL_DATA = path.join(home, 'data')
process.env.HOME = home
process.env.USERPROFILE = home
for (const k of ['CLAUDE_CONFIG_DIR', 'CODEX_HOME', 'PI_CODING_AGENT_DIR']) delete process.env[k]

const { setSkillActivation } = await import('./activation.ts')
const { placeableSkillNames, prepareRunSkills } = await import('./run-skills.ts')
const { isProjectSkill, panelSkillStore } = await import('./config.ts')
const { oldBundledStore } = await import('../bundled-skills.ts')
const { adoptLibrary, deleteLibrary, listLibrary, readLibrary, writeLibrary, writeLibraryEntry } =
  await import('../library.ts')
const { readOutsideLedger } = await import('../cli/outside.ts')
const { ALL_AGENTS } = await import('../../shared/commands.ts')
const { getCli } = await import('../../shared/clis.ts')
const { namedSkillsNote } = await import('../../shared/skills/activation.ts')

const skillMd = (name: string, desc: string) => `---\nname: ${name}\ndescription: ${desc}\n---\n正文\n`

test('面板里的技能：全局的每轮都带，改成按项目只记一笔、只给打开了它的项目带；Agent 自己目录里的只读', async () => {
  // 用户在终端里给 Claude Code 放的技能：面板只看不改
  const own = path.join(home, '.claude/skills/term-skill')
  mkdirSync(own, { recursive: true })
  writeFileSync(path.join(own, 'SKILL.md'), skillMd('term-skill', '终端里的'))
  await assert.rejects(writeLibrary('claude', 'skill', 'term-skill', 'x', false))
  await assert.rejects(deleteLibrary('claude', 'skill', 'term-skill'))
  await assert.rejects(setSkillActivation({ name: 'term-skill', activation: 'project' }), '不在面板里的不能切')
  assert.equal(readFileSync(path.join(own, 'SKILL.md'), 'utf8'), skillMd('term-skill', '终端里的'))

  // 在面板里建的：存数据目录 user-skills/，不进任何 CLI 的目录
  await writeLibrary(ALL_AGENTS, 'skill', 'my-skill', skillMd('my-skill', '我自己的'), true)
  assert.ok(existsSync(path.join(panelSkillStore(), 'my-skill/SKILL.md')))
  assert.ok(!existsSync(path.join(home, '.claude/skills/my-skill')))
  // 库里列出来：面板的那份带生效方式（Agent 目录里的只在这个 Agent 启用时列，这里不比）
  const mine = (await listLibrary('skill')).filter((i) => i.cli === ALL_AGENTS)
  assert.deepEqual(
    mine.map((i) => [i.name, i.activation]),
    [['my-skill', 'global']],
  )
  assert.match((await readLibrary('claude', 'skill', 'term-skill')).content, /终端里的/)
  // 全局的：角色没点名、项目没打开也带
  const g = await prepareRunSkills({ def: getCli('claude')!, projectId: 'p0', opened: [], roleSkills: [] })
  assert.deepEqual(g.names, ['my-skill'])
  assert.ok(existsSync(path.join(g.args[1], '.claude/skills/my-skill/SKILL.md')))

  const r = await setSkillActivation({ name: 'my-skill', activation: 'project' })
  assert.deepEqual(r.moved, [])
  assert.ok(isProjectSkill('my-skill'))
  assert.ok(existsSync(path.join(panelSkillStore(), 'my-skill/SKILL.md')), '文件不挪地方')
  assert.match((await readLibrary(ALL_AGENTS, 'skill', 'my-skill')).content, /我自己的/)
  const off = await prepareRunSkills({ def: getCli('claude')!, projectId: 'p0', opened: [], roleSkills: [] })
  assert.deepEqual(off.names, [], '按项目的、项目没打开：不带')

  // 自带技能：原地读随包的那份，改成按项目只是记一笔，不往数据目录复制、也没有副本要撤
  const b = await setSkillActivation({ name: 'grilling', activation: 'project' })
  assert.deepEqual(b.removed, [])
  assert.ok(isProjectSkill('grilling'))
  assert.ok(!existsSync(oldBundledStore()), '数据目录里不再有自带技能的复制品')
})

test('收进面板：复制留着原件，移过去原件进回收站并记外写的账；面板里已有同名的先问', async () => {
  const dir = path.join(home, '.claude/skills/adopt-me')
  mkdirSync(path.join(dir, 'refs'), { recursive: true })
  writeFileSync(path.join(dir, 'SKILL.md'), skillMd('adopt-me', '要收进来的'))
  writeFileSync(path.join(dir, 'refs/a.md'), 'a')
  const c = await adoptLibrary('claude', 'skill', 'adopt-me', { move: false, overwrite: false })
  assert.deepEqual(c, { done: true, exists: false })
  assert.ok(existsSync(path.join(panelSkillStore(), 'adopt-me/refs/a.md')))
  assert.ok(existsSync(dir), '复制：原件还在')
  // 已有同名的：不覆盖，回 exists
  const again = await adoptLibrary('claude', 'skill', 'adopt-me', { move: true, overwrite: false })
  assert.deepEqual(again, { done: false, exists: true })
  assert.ok(existsSync(dir))
  const m = await adoptLibrary('claude', 'skill', 'adopt-me', { move: true, overwrite: true })
  assert.ok(m.done && m.trash && existsSync(path.join(m.trash, 'SKILL.md')), '原件在回收站里')
  assert.ok(!existsSync(dir), '移走后 CLI 目录里没有了')
  assert.equal((await readOutsideLedger())[dir]?.what, 'library')

  // 命令：Claude Code 目录里的 md 收进面板的命令目录
  const cmd = path.join(home, '.claude/commands/hello.md')
  mkdirSync(path.dirname(cmd), { recursive: true })
  writeFileSync(cmd, '---\ndescription: 打招呼\n---\n说你好 $ARGUMENTS\n')
  await adoptLibrary('claude', 'command', 'hello', { move: true, overwrite: false })
  assert.ok(!existsSync(cmd))
  assert.match((await readLibrary(ALL_AGENTS, 'command', 'hello')).content, /说你好/)
  await setSkillActivation({ name: 'my-skill', activation: 'project' })
  await deleteLibrary(ALL_AGENTS, 'skill', 'adopt-me')
})

test('收进面板：原件在 P4 里没签出、是只读的，收进来的能接着改；以前收进来只读的存的时候也去掉只读', async () => {
  const dir = path.join(home, '.claude/skills/from-p4')
  mkdirSync(path.join(dir, 'scripts'), { recursive: true })
  writeFileSync(path.join(dir, 'SKILL.md'), skillMd('from-p4', 'P4 里的'), { mode: 0o444 })
  writeFileSync(path.join(dir, 'scripts/run.sh'), '#!/bin/sh\n', { mode: 0o555 })
  await adoptLibrary('claude', 'skill', 'from-p4', { move: false, overwrite: false })
  // 看权限位，不看写不写得进去：测试常用 root 跑，只读拦不住它
  const mode = (f: string) => statSync(path.join(panelSkillStore(), 'from-p4', f)).mode & 0o777
  assert.equal(mode('SKILL.md') & 0o200, 0o200)
  if (process.platform !== 'win32') assert.equal(mode('scripts/run.sh'), 0o755, '可执行位还在')
  for (const f of ['SKILL.md', 'scripts/run.sh']) chmodSync(path.join(panelSkillStore(), 'from-p4', f), 0o444)
  await writeLibrary(ALL_AGENTS, 'skill', 'from-p4', skillMd('from-p4', '改过'), false)
  await writeLibraryEntry(ALL_AGENTS, 'skill', 'from-p4', 'scripts/run.sh', 'echo 1\n')
  assert.deepEqual([mode('SKILL.md') & 0o200, mode('scripts/run.sh') & 0o200], [0o200, 0o200])
  await deleteLibrary(ALL_AGENTS, 'skill', 'from-p4')
})

test('每轮带技能：按 CLI 定义给参数或协议请求，没有 runSkills 的在提示里列路径', async () => {
  const claude = getCli('claude')!
  const r = await prepareRunSkills({ def: claude, projectId: 'p1', opened: ['my-skill', 'grilling'], roleSkills: [] })
  assert.deepEqual(r.names, ['grilling', 'my-skill'])
  assert.equal(r.args[0], '--add-dir')
  // Claude Code 从 --add-dir 目录下的 .claude/skills 读技能
  assert.ok(existsSync(path.join(r.args[1], '.claude/skills/my-skill/SKILL.md')))
  assert.ok(existsSync(path.join(r.args[1], '.claude/skills/grilling/SKILL.md')))
  assert.equal(r.note, '')

  // 关掉一个，下一轮目录里就没有了
  const r2 = await prepareRunSkills({ def: claude, projectId: 'p1', opened: ['grilling'], roleSkills: [] })
  assert.ok(!existsSync(path.join(r2.args[1], '.claude/skills/my-skill')))

  // Codex 走协议：开会话前告诉 app-server 技能目录
  const codex = await prepareRunSkills({ def: getCli('codex')!, projectId: 'p1', opened: ['grilling'], roleSkills: [] })
  assert.equal(codex.rpc?.method, 'skills/extraRoots/set')
  const roots = (codex.rpc!.params as { extraRoots: string[] }).extraRoots
  assert.ok(existsSync(path.join(roots[0], 'grilling/SKILL.md')))

  // 自定义 CLI 没写 runSkills：不加参数，提示里只列这一轮带的（角色自带的）技能和路径
  const plain = await prepareRunSkills({
    def: { id: 'mine', runSkills: undefined },
    projectId: 'p1',
    opened: [],
    roleSkills: ['grilling'],
  })
  assert.deepEqual(plain.args, [])
  assert.match(plain.note, /^## 这一轮带的技能/)
  assert.match(plain.note, /grilling.*SKILL\.md/)
  assert.ok(!plain.note.includes('my-skill'), '没点名的不列')

  // 项目没打开、角色也没点名：什么都不带
  assert.deepEqual((await prepareRunSkills({ def: claude, projectId: 'p2', opened: [], roleSkills: [] })).args, [])
})

test('启动时只带角色的技能：装着的自带技能不再整个带上，「每个对话都带」的当成角色自带（ADR 0083）', async () => {
  const claude = getCli('claude')!
  // 自带技能：角色没点名就不带（以前 Claude Code 每轮连 ~/.agents/skills 整个带上）
  const none = await prepareRunSkills({ def: claude, projectId: 'p2', opened: [], roleSkills: [] })
  assert.deepEqual(none.names, [])
  assert.deepEqual(none.args, [])
  assert.ok(!claude.runSkills!.args.join(' ').includes('.agents'), 'Claude Code 不再加 ~/.agents/skills')

  // 角色点名的从随包的那份复制进这一轮的目录
  const role = await prepareRunSkills({ def: claude, projectId: 'p2', opened: [], roleSkills: ['project-vcs'] })
  assert.deepEqual(role.names, ['project-vcs'])
  assert.ok(existsSync(path.join(role.args[1], '.claude/skills/project-vcs/SKILL.md')))
  assert.ok(!existsSync(path.join(role.args[1], '.claude/skills/brainstorming')))
  assert.equal(role.note, '')
  assert.equal(role.dir, path.join(role.args[1], '.claude/skills').replaceAll('\\', '/'))

  // 用户设成每个对话都带的：一起带上，提示里补一句（角色设定里没列它）
  const all = await prepareRunSkills({
    def: claude,
    projectId: 'p2',
    opened: [],
    roleSkills: ['project-vcs'],
    always: ['brainstorming', 'project-vcs'],
  })
  assert.deepEqual(all.names, ['brainstorming', 'project-vcs'])
  assert.match(all.note, /每个对话都按这些技能做：`brainstorming`，/)

  // 要带的不一样就分目录：同一个项目里不同角色的对话同时在跑，不会把对方正在用的那份换掉
  assert.notEqual(all.args[1], role.args[1])
  assert.ok(existsSync(path.join(role.args[1], '.claude/skills/project-vcs/SKILL.md')))
})

test('插件带的技能不再每轮带上：只进技能目录（由面板推正文）和「/」菜单，按项目的插件只在打开了的项目里算', async () => {
  const { setPluginSkillSources } = await import('../bundled-skills.ts')
  const { setInstalledPlugins, setEnabledPlugins } = await import('../../shared/plugins/index.ts')
  const { pluginSkillsFor } = await import('./plugin-skills.ts')
  const { pluginSkillCommands } = await import('../plugins/contrib.ts')
  const plug = (id: string, skill: string) => {
    const dir = path.join(home, 'plugins', id)
    mkdirSync(path.join(dir, 'skills/diagram', skill), { recursive: true })
    writeFileSync(path.join(dir, 'skills/diagram', skill, 'SKILL.md'), skillMd(skill, `${skill} 画架构图`))
    return dir
  }
  setPluginSkillSources([
    { id: 'archify', dir: plug('archify', 'archify'), stamp: '1' },
    { id: 'ue', dir: plug('ue', 'ue-only'), stamp: '1' },
  ])
  setInstalledPlugins([
    { id: 'archify', name: 'Archify 架构图', activation: 'global', agents: [] },
    { id: 'ue', name: 'UE', activation: 'project', agents: [] },
  ] as never)
  setEnabledPlugins({ archify: { enabled: true }, ue: { enabled: true } } as never)

  // 按项目的插件：项目没打开它就不算
  const none = await pluginSkillsFor({ capabilities: {} })
  assert.deepEqual(
    none.map((p) => p.entry.name),
    ['archify'],
  )
  const both = await pluginSkillsFor({ capabilities: { plugins: ['ue'] } })
  assert.deepEqual(both.map((p) => p.entry.name).sort(), ['archify', 'ue-only'])

  // 开跑时不带：角色没点名的插件技能不进这一轮的目录
  const r = await prepareRunSkills({ def: getCli('claude')!, projectId: 'p3', opened: [], roleSkills: [] })
  assert.ok(!r.names.includes('archify'))
  // 角色点名了插件技能（挂载能力的技能）：照样带上
  const m = await prepareRunSkills({ def: getCli('claude')!, projectId: 'p3', opened: [], roleSkills: ['archify'] })
  assert.ok(existsSync(path.join(m.args[1], '.claude/skills/archify/SKILL.md')))
  // 用户点名的插件技能（角色没带）：认得出、带上，并在提示里说在哪（2026-12-01 实跑：猜路径读不到就去磁盘上翻）
  assert.ok((await placeableSkillNames()).includes('archify'))
  const n = await prepareRunSkills({
    def: getCli('claude')!,
    projectId: 'p3',
    opened: [],
    roleSkills: [],
    named: ['archify'],
  })
  assert.ok(n.names.includes('archify'))
  assert.deepEqual(
    n.named.map((x) => x.name),
    ['archify'],
  )
  assert.ok(existsSync(path.join(n.named[0].dir, 'archify/SKILL.md')))
  assert.match(namedSkillsNote(n.named), /用户点名的技能 `archify`（`.*\/archify\/SKILL\.md`）/)

  // 「/」菜单里也有它，由面板展开
  const cmds = await pluginSkillCommands()
  assert.deepEqual(
    cmds.map((c) => [c.name, c.kind]),
    [
      ['archify', 'skill'],
      ['ue-only', 'skill'],
    ],
  )

  // 关掉插件：就不算了
  setEnabledPlugins({ archify: { enabled: false }, ue: { enabled: true } } as never)
  assert.deepEqual(await pluginSkillsFor({ capabilities: {} }), [])
})

test('点名技能不动系统提示词用到的内容：目录、说明和没点名时一样，点名的另放一个目录', async () => {
  const want = { projectId: 'p4', opened: [], roleSkills: ['grilling'], always: ['coding-standards'] }
  assert.ok(getCli('pi')!.runSkills?.inSystemPrompt, 'Pi 1.11.0 实测')
  for (const id of ['claude', 'codex', 'pi', 'commandcode']) {
    const def = getCli(id)!
    const plain = await prepareRunSkills({ def, ...want })
    const named = await prepareRunSkills({ def, ...want, named: ['brainstorming'] })
    // 角色设定里写着技能目录、系统提示词里带着 note：用户这句话点了谁都不能让它们变（变一次缓存就整段重算）
    assert.equal(named.dir, plain.dir, id)
    assert.equal(named.note, plain.note, id)
    assert.equal(named.noteOf, plain.noteOf, id)
    assert.deepEqual(plain.named, [], id)
    assert.ok(named.names.includes('brainstorming'), id)
    const [p] = named.named
    assert.notEqual(p.dir, named.dir, id)
    assert.ok(existsSync(path.join(p.dir, 'brainstorming/SKILL.md')), id)
    // Pi 把收到的技能列进自己的系统提示词：点名的不交给它，只在消息里写路径
    if (def.runSkills?.inSystemPrompt) {
      assert.deepEqual(named.args, plain.args, id)
      continue
    }
    // 其余的两个目录都交给 CLI：参数各来一遍，走协议的数组里两项
    if (def.runSkills?.rpc) {
      const { params } = named.rpc as { params: { extraRoots: string[] } }
      assert.deepEqual(
        params.extraRoots.map((x) => x.replaceAll('\\', '/')),
        [named.dir, p.dir],
        id,
      )
    } else {
      assert.deepEqual(named.args.slice(0, plain.args.length), plain.args, id)
      assert.equal(named.args.length, plain.args.length * 2, id)
      assert.equal(named.args[plain.args.length], plain.args[0], id)
    }
  }
  // 点名的已经在带的技能里（用户自己的全局技能）：不另放，说明指到原来的目录
  const mine = await prepareRunSkills({ def: getCli('claude')!, ...want, always: [], named: ['grilling'] })
  assert.deepEqual(mine.named, [], '角色自带的：角色设定里已经写了在哪')
})
