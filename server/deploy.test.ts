import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { composeAgentsMd, DeployRun } from '../shared/deploy.ts'

// 自带技能装在数据目录（ADR 0083）：store.ts 在模块顶层就算数据目录，import 之前换成临时的，不碰真正的 ~/.agent-panel
process.env.AGENT_PANEL_DATA = mkdtempSync(path.join(tmpdir(), 'deploy-data-'))
const { deploy, skillUpdates, globalDocFor } = await import('./deploy.ts')
const { bundledStore, installBundled } = await import('./bundled-skills.ts')
const { dataPath, writeJsonAtomic } = await import('./store.ts')

/**
 * 按键还原环境变量。不能写 process.env = old：换成普通对象后再设 HOME，os.homedir() 读不到，
 * 后面的用例会写进前一条用例的临时目录（同一个文件的第二条用例就是这样挂的）
 */
function restoreEnv(old: NodeJS.ProcessEnv) {
  for (const k of Object.keys(process.env)) if (!(k in old)) delete process.env[k]
  Object.assign(process.env, old)
}

test('部署：技能按分类放进 ~/.agents/skills，全局说明附上技能清单写进各 CLI，原文件备份', async () => {
  const home = mkdtempSync(path.join(tmpdir(), 'deploy-'))
  const old = { ...process.env }
  // Windows 上 os.homedir() 读 USERPROFILE，两个都设才能真的隔离到临时目录
  process.env.HOME = home
  process.env.USERPROFILE = home
  for (const k of ['CLAUDE_CONFIG_DIR', 'CODEX_HOME', 'PI_CODING_AGENT_DIR']) delete process.env[k]
  try {
    const piDoc = path.join(home, '.pi/agent/AGENTS.md')
    mkdirSync(path.dirname(piDoc), { recursive: true })
    writeFileSync(piDoc, '用户自己的')
    const run = DeployRun.parse({
      agentsMd: '# 规则\n',
      skills: ['grilling'],
      clis: ['claude', 'pi'],
      writeFiles: true,
    })
    const r = await deploy(run)
    assert.deepEqual(r.skills, ['grilling'])
    const skill = path.join(home, '.agents/skills/workflow/grilling/SKILL.md')
    assert.ok(existsSync(skill))

    const claude = readFileSync(path.join(home, '.claude/CLAUDE.md'), 'utf8')
    assert.ok(claude.startsWith('# 规则\n\n## 技能'))
    assert.ok(claude.includes('~/.agents/skills/workflow/grilling/SKILL.md'))
    assert.equal(readFileSync(piDoc, 'utf8'), claude)
    assert.equal(readFileSync(`${piDoc}.bak`, 'utf8'), '用户自己的')
    assert.ok(!existsSync(path.join(home, '.codex/AGENTS.md')), '没选的 CLI 不写')

    // 再部署一次什么都不变
    const again = await deploy(run)
    assert.deepEqual(again.skills, [])
    assert.ok(again.docs.every((d) => d.result === 'same'))

    // 改过的技能不覆盖、取消勾选也不删；没改过的取消勾选就移除
    writeFileSync(skill, '改过')
    // 和自带的不同就提示可以更新；没勾选的不提示（部署不会动它，提示点会一直消不掉）
    assert.deepEqual((await skillUpdates(['grilling'])).deployed, ['grilling'])
    assert.deepEqual((await skillUpdates([])).deployed, [])
    const kept = await deploy({ ...run, skills: [] })
    assert.deepEqual(kept.kept, ['grilling'])
    assert.equal(readFileSync(skill, 'utf8'), '改过')
    await deploy({ ...run, overwrite: true })
    assert.notEqual(readFileSync(skill, 'utf8'), '改过')
    const removed = await deploy({ ...run, skills: [] })
    assert.deepEqual(removed.removed, ['grilling'])
    assert.ok(!existsSync(skill))
    assert.ok(!readFileSync(piDoc, 'utf8').includes('## 技能'))
  } finally {
    restoreEnv(old)
    rmSync(home, { recursive: true, force: true })
  }
})

test('默认不写 CLI 目录：启动时带上全局说明；以前面板写的清掉并换回备份，用户改过的留着', async () => {
  const home = mkdtempSync(path.join(tmpdir(), 'deploy-inject-'))
  const old = { ...process.env }
  process.env.HOME = home
  process.env.USERPROFILE = home
  for (const k of ['CLAUDE_CONFIG_DIR', 'CODEX_HOME', 'PI_CODING_AGENT_DIR']) delete process.env[k]
  try {
    const piDoc = path.join(home, '.pi/agent/AGENTS.md')
    const claudeDoc = path.join(home, '.claude/CLAUDE.md')
    const codexDoc = path.join(home, '.codex/AGENTS.md')
    mkdirSync(path.dirname(piDoc), { recursive: true })
    mkdirSync(path.dirname(codexDoc), { recursive: true })
    writeFileSync(piDoc, '用户自己的')
    writeFileSync(codexDoc, 'Codex 用户自己的，面板没写过')
    const files = DeployRun.parse({ agentsMd: '# 规则\n', clis: ['claude', 'pi'], writeFiles: true })
    await deploy(files)
    assert.equal(readFileSync(piDoc, 'utf8'), '# 规则\n')
    // 用户后来改了 Claude 那份：关掉开关时留着
    writeFileSync(claudeDoc, '# 规则\n用户加的一行\n')
    const r = await deploy({ ...files, writeFiles: false })
    assert.equal(readFileSync(piDoc, 'utf8'), '用户自己的', '面板写的删掉，换回当初备份的用户文件')
    assert.ok(!existsSync(`${piDoc}.bak`))
    assert.equal(readFileSync(claudeDoc, 'utf8'), '# 规则\n用户加的一行\n', '用户改过的留着')
    assert.equal(readFileSync(codexDoc, 'utf8'), 'Codex 用户自己的，面板没写过')
    assert.deepEqual(
      r.docs.map((d) => [d.cli, d.result, !!d.restored]),
      [
        ['claude', 'kept', false],
        ['pi', 'removed', true],
      ],
    )
    // 启动时带上（按保存的配置）：选了的 CLI 拿到正文，没选的、打开了开关的拿不到；从没保存过部署设置的不带
    assert.equal(await globalDocFor('pi'), '', '没保存过部署设置时不带内置模板')
    await writeJsonAtomic(dataPath('config/deploy.json'), { ...files, writeFiles: false })
    assert.equal(await globalDocFor('pi'), '# 规则')
    assert.equal(await globalDocFor('codex'), '')
    await writeJsonAtomic(dataPath('config/deploy.json'), files)
    assert.equal(await globalDocFor('pi'), '', '写进了 CLI 的文件就不再重复带')
  } finally {
    restoreEnv(old)
    rmSync(home, { recursive: true, force: true })
  }
})

test('没有选技能时全局说明原样输出', () => {
  assert.equal(composeAgentsMd('# 规则\n\n', []), '# 规则\n')
  assert.equal(composeAgentsMd('', []), '')
})

test('同一个技能的两份（自带 Skill 页装进数据目录的、部署放的）：一处更新（覆盖）另一份也换成这一版，两边的提示一起消；另一处没装的不顺手装', async () => {
  const home = mkdtempSync(path.join(tmpdir(), 'deploy-sync-'))
  const old = { ...process.env }
  process.env.HOME = home
  process.env.USERPROFILE = home
  for (const k of ['CLAUDE_CONFIG_DIR', 'CODEX_HOME', 'PI_CODING_AGENT_DIR']) delete process.env[k]
  try {
    const shared = path.join(bundledStore(), 'grilling/SKILL.md')
    const deployed = path.join(home, '.agents/skills/workflow/grilling/SKILL.md')
    const run = DeployRun.parse({ agentsMd: '', skills: ['grilling'], clis: [] })
    await installBundled(['grilling'], [], false)
    await deploy(run)
    const fresh = readFileSync(shared, 'utf8')
    // 两份都被改过：部署（勾覆盖）一次，两份都回到这一版
    writeFileSync(shared, '改过')
    writeFileSync(deployed, '改过')
    assert.deepEqual(await skillUpdates(['grilling']), { shared: ['grilling'], deployed: ['grilling'] })
    await deploy({ ...run, overwrite: true })
    assert.equal(readFileSync(shared, 'utf8'), fresh)
    assert.equal(readFileSync(deployed, 'utf8'), fresh)
    assert.deepEqual(await skillUpdates(['grilling']), { shared: [], deployed: [] })
    // 反过来：在「自带 Skill」页更新，部署那份也换掉
    writeFileSync(shared, '改过')
    writeFileSync(deployed, '改过')
    await installBundled(['grilling'], [], true)
    assert.deepEqual(await skillUpdates(['grilling']), { shared: [], deployed: [] })
    // 不勾覆盖时两边都不动
    writeFileSync(deployed, '改过')
    await installBundled(['grilling'], [], false)
    assert.equal(readFileSync(deployed, 'utf8'), '改过')
    // 另一处没装的不顺手装上
    rmSync(path.dirname(shared), { recursive: true, force: true })
    await deploy({ ...run, overwrite: true })
    assert.ok(!existsSync(shared))
  } finally {
    restoreEnv(old)
    rmSync(home, { recursive: true, force: true })
  }
})
