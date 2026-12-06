import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { composeAgentsMd, DeployRun } from '../shared/deploy.ts'

// 自带技能装在数据目录（ADR 0083）：store.ts 在模块顶层就算数据目录，import 之前换成临时的，不碰真正的 ~/.agent-panel
process.env.AGENT_PANEL_DATA = mkdtempSync(path.join(tmpdir(), 'deploy-data-'))
const { deploy, skillUpdates, globalDocFor } = await import('./deploy.ts')
const { dataPath, writeJsonAtomic } = await import('./store.ts')

/**
 * 按键还原环境变量。不能写 process.env = old：换成普通对象后再设 HOME，os.homedir() 读不到，
 * 后面的用例会写进前一条用例的临时目录（同一个文件的第二条用例就是这样挂的）
 */
function restoreEnv(old: NodeJS.ProcessEnv) {
  for (const k of Object.keys(process.env)) if (!(k in old)) delete process.env[k]
  Object.assign(process.env, old)
}

test('部署：只写全局说明，不再往 ~/.agents/skills 放技能（ADR 0100），原文件备份', async () => {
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
    // 旧配置里还勾着技能（迁移 0016 之前）：照样不放
    const run = DeployRun.parse({
      agentsMd: '# 规则\n',
      skills: ['grilling'],
      clis: ['claude', 'pi'],
      writeFiles: true,
    })
    const r = await deploy(run)
    assert.deepEqual(r.skills, [])
    assert.ok(!existsSync(path.join(home, '.agents/skills')), '不碰 Agent 的技能目录')
    const claude = readFileSync(path.join(home, '.claude/CLAUDE.md'), 'utf8')
    assert.equal(claude, '# 规则\n', '全局说明不再附技能清单')
    assert.equal(readFileSync(piDoc, 'utf8'), claude)
    assert.equal(readFileSync(`${piDoc}.bak`, 'utf8'), '用户自己的')
    assert.ok(!existsSync(path.join(home, '.codex/AGENTS.md')), '没选的 CLI 不写')
    const again = await deploy(run)
    assert.ok(again.docs.every((d) => d.result === 'same'))
    assert.deepEqual(await skillUpdates(['grilling']), { shared: [], deployed: [] }, '不再有手动更新')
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
