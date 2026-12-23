/**
 * 自带技能原地读随包的那份（用户 2026-12-16）：不往数据目录、Agent 目录复制；以前留下的复制品启动时清掉。
 * 数据目录和用户目录都换成临时的：store.ts 在模块顶层就算数据目录，要在 import 之前设好
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

const home = mkdtempSync(path.join(tmpdir(), 'bundled-store-'))
process.env.AGENT_PANEL_DATA = path.join(home, 'data')
process.env.HOME = home
process.env.USERPROFILE = home
for (const k of ['CLAUDE_CONFIG_DIR', 'CODEX_HOME', 'PI_CODING_AGENT_DIR']) delete process.env[k]

const { entries, legacySharedRoot, listBundled, oldBundledStore } = await import('../bundled-skills.ts')
const { recordInstalled, treeHash } = await import('./installed-record.ts')
const { moveFromLegacyRoot, skipLegacyMove } = await import('./store-move.ts')
const { adoptInstall } = await import('./agent-install.ts')
const { cleanupOldStore } = await import('./old-store.ts')
const { cleanupReport, cleanupSeen } = await import('../cli/outside-cleanup.ts')
const { prepareRunSkills } = await import('./run-skills.ts')
const { skillBody } = await import('./skill-body.ts')
const { coreSkillCommands } = await import('./slash-skills.ts')
const { trashRoot } = await import('./trash.ts')
const { dataPath } = await import('../store.ts')
const { getCli } = await import('../../shared/clis.ts')

const source = path.resolve(import.meta.dirname, '../../skills')
const skillDirs = readdirSync(source, { withFileTypes: true })
  .filter((d) => d.isDirectory())
  .flatMap((d) => readdirSync(path.join(source, d.name)))

/** 把一个自带技能照原样（或改一下 SKILL.md）放进 root/<名字> */
async function put(root: string, name: string, text?: string) {
  const e = (await entries()).find((x) => x.name === name)!
  for (const [rel, buf] of e.files) {
    mkdirSync(path.dirname(path.join(root, name, rel)), { recursive: true })
    writeFileSync(path.join(root, name, rel), rel === 'SKILL.md' && text ? text : buf)
  }
}
/** 主目录里除了面板数据目录以外的所有文件 */
const outside = () =>
  readdirSync(home, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile())
    .map((e) => path.relative(home, path.join(e.parentPath, e.name)).split(path.sep).join('/'))
    .filter((p) => !p.startsWith('data/'))

test('新装的数据目录不清 ~/.agents/skills：换空目录之前装给 Codex 的还在那里，账是空的、认不出来', async () => {
  const legacy = legacySharedRoot()
  await put(legacy, 'grilling')
  await skipLegacyMove()
  await moveFromLegacyRoot(await entries())
  assert.ok(existsSync(path.join(legacy, 'grilling/SKILL.md')))
  rmSync(legacy, { recursive: true })
  rmSync(dataPath('config/bundled-skills-moved.json'))
})

test('~/.agents/skills 里以前装的：没改过的删掉、改过的原样留着，只清一次', async () => {
  const all = await entries()
  const legacy = legacySharedRoot()
  await put(legacy, 'openspec')
  await put(legacy, 'brainstorming', '用户改过的')
  // 用户点「装到 Agent」装给 Codex 的也在这个目录里：账上有的不是旧版本留下的
  await put(legacy, 'grilling')
  await adoptInstall('grilling', 'codex', path.join(legacy, 'grilling'))
  await moveFromLegacyRoot(all)
  assert.ok(!existsSync(path.join(legacy, 'openspec')), '没改过的从用户目录删掉（Codex 这些就不会启动时全读进去）')
  assert.equal(readFileSync(path.join(legacy, 'brainstorming/SKILL.md'), 'utf8'), '用户改过的', '用户的内容原样留着')
  assert.ok(!existsSync(oldBundledStore()), '不再往数据目录复制')
  assert.ok(existsSync(dataPath('config/bundled-skills-moved.json')))
  assert.ok(existsSync(path.join(legacy, 'grilling/SKILL.md')), '用户装给 Codex 的不删')
  // 做过一次就不再看：之后放进去的不动
  await put(legacy, 'openspec')
  await moveFromLegacyRoot(all)
  assert.ok(existsSync(path.join(legacy, 'openspec/SKILL.md')))
})

test('自带 Skill：原地读随包的那份，列表、推正文、「/」菜单、每轮带技能都不往别处复制', async () => {
  const before = outside()
  const list = await listBundled()
  assert.equal(list.length, skillDirs.length)
  const one = list.find((s) => s.name === 'task-records')!
  assert.equal(one.status.shared, 'same')
  assert.equal(one.dir, path.join(source, one.category, 'task-records').replaceAll('\\', '/'))
  assert.ok(one.files >= 4, '带上了模板')
  // 详情页要能列出它带哪些文件：树里不含 SKILL.md，目录排在文件前，files 和树里的文件数一致
  assert.ok(one.tree, '自带 Skill 要带文件树')
  assert.equal(
    one.tree.entries.some((x) => x.path.toLowerCase() === 'skill.md'),
    false,
  )
  assert.equal(one.tree.entries.filter((x) => x.type === 'file').length, one.files)
  const at = (p: string) => one.tree!.entries.findIndex((x) => x.path === p)
  assert.ok(at('templates') < at('templates/design.md'))

  // 推正文：目录就是随包的那份，子文件读得到
  const body = (await skillBody('task-records'))!
  assert.equal(body.dir, one.dir)
  assert.ok(body.files.includes('templates/design.md'))
  assert.ok(existsSync(path.join(body.dir, 'templates/design.md')))
  // 「/」菜单：路径指向随包的那份
  const cmd = (await coreSkillCommands()).find((c) => c.name === 'task-records')!
  assert.equal(cmd.path, path.join(source, one.category, 'task-records', 'SKILL.md'))

  // 每轮带技能：只在面板数据目录里拼这一轮的目录
  const r = await prepareRunSkills({ def: getCli('claude')!, projectId: 'p', opened: [], roleSkills: ['task-records'] })
  assert.ok(existsSync(path.join(r.args[1]!, '.claude/skills/task-records/templates/design.md')))
  assert.ok(r.args[1]!.startsWith(dataPath('run-skills')))

  // 面板补充（ADR 0107）：推的正文和这一轮技能目录里的 SKILL.md 把 panel.md 接在前面，不单独放 panel.md；随包的那份原样
  const pushed = (await skillBody('project-testing'))!
  assert.ok(
    pushed.body.indexOf('submit_verdict') > 0 && pushed.body.indexOf('submit_verdict') < pushed.body.indexOf('\n# '),
  )
  assert.ok(!pushed.files.includes('panel.md'))
  assert.doesNotMatch(readFileSync(path.join(pushed.dir, 'SKILL.md'), 'utf8'), /submit_verdict/)
  const r2 = await prepareRunSkills({
    def: getCli('claude')!,
    projectId: 'p',
    opened: [],
    roleSkills: ['project-testing'],
  })
  const placed = path.join(r2.args[1]!, '.claude/skills/project-testing')
  assert.match(
    readFileSync(path.join(placed, 'SKILL.md'), 'utf8'),
    /^---\n[\s\S]*?\n---\n\n## 在 Agent 面板里[\s\S]*submit_verdict/,
  )
  assert.ok(!existsSync(path.join(placed, 'panel.md')))
  // 「/」展开：面板补充也在前面
  const { expandSlash } = await import('../slash.ts')
  const expanded = await expandSlash('/project-testing 验收一下', 'claude', process.cwd(), false)
  assert.match(expanded, /在 Agent 面板里[\s\S]*submit_verdict[\s\S]*## 要求\n验收一下/)

  assert.ok(!existsSync(oldBundledStore()), '数据目录里没有自带技能的复制品')
  assert.deepEqual(outside(), before, '面板数据目录以外没有多出任何文件')
})

test('清掉以前复制到数据目录的自带技能：没改过的删掉，改过的、认不出来的进回收站并提示一次', async () => {
  const all = await entries()
  const root = oldBundledStore()
  await put(root, 'project-vcs')
  // 面板当初装的旧版（记过指纹）
  mkdirSync(path.join(root, 'project-testing'), { recursive: true })
  writeFileSync(path.join(root, 'project-testing', 'SKILL.md'), '面板装的旧版')
  await recordInstalled('project-testing', treeHash([['SKILL.md', Buffer.from('面板装的旧版')]]))
  await put(root, 'coding-standards', '用户改的')
  mkdirSync(path.join(root, 'someone-else'), { recursive: true })
  writeFileSync(path.join(root, 'someone-else', 'SKILL.md'), '不认识的')

  const r = await cleanupOldStore(all)
  assert.deepEqual(r.removed.sort(), ['project-testing', 'project-vcs'])
  assert.deepEqual(r.trashed.sort(), ['coding-standards', 'someone-else'])
  assert.ok(!existsSync(root), '整个目录清掉')
  const trashed = readdirSync(path.join(trashRoot(), 'bundled-skills'), { recursive: true }).map(String)
  assert.ok(trashed.some((p) => p.endsWith(path.join('coding-standards', 'SKILL.md'))))
  // 改过的进了清理报告，界面提示一次，看过就清
  const report = await cleanupReport()
  assert.deepEqual(report.map((x) => [x.kind, x.result, path.basename(x.path)]).sort(), [
    ['skill-copy', 'trashed', 'coding-standards'],
    ['skill-copy', 'trashed', 'someone-else'],
  ])
  await cleanupSeen()
  assert.deepEqual(await cleanupReport(), [], '提示只给一次')
  // 目录没了之后再跑什么都不做
  assert.deepEqual(await cleanupOldStore(all), { removed: [], trashed: [] })
})
