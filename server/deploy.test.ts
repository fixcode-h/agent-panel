import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createHash } from 'node:crypto'
import {
  composeAgentsMd,
  DeployRun,
  deployTemplate,
  globalDocPrompt,
  type DeployResult,
  type DeployState,
} from '../shared/deploy.ts'

// 自带技能装在数据目录（ADR 0083）：store.ts 在模块顶层就算数据目录，import 之前换成临时的，不碰真正的 ~/.agent-panel
process.env.AGENT_PANEL_DATA = mkdtempSync(path.join(tmpdir(), 'deploy-data-'))
const { cleanupDocs, cleanupOldGlobalDocs, deployApi, skillUpdates, globalDocFor } = await import('./deploy.ts')
const { dataPath, writeJsonAtomic } = await import('./store.ts')

/**
 * 按键还原环境变量。不能写 process.env = old：换成普通对象后再设 HOME，os.homedir() 读不到，
 * 后面的用例会写进前一条用例的临时目录（同一个文件的第二条用例就是这样挂的）
 */
const sha = (t: string) => createHash('sha1').update(t).digest('hex')

function restoreEnv(old: NodeJS.ProcessEnv) {
  for (const k of Object.keys(process.env)) if (!(k in old)) delete process.env[k]
  Object.assign(process.env, old)
}

test('全局说明不写 CLI 目录：启动时带上；以前面板写的清掉并换回备份，用户改过的留着（ADR 0104）', async () => {
  const home = mkdtempSync(path.join(tmpdir(), 'deploy-inject-'))
  const old = { ...process.env }
  // Windows 上 os.homedir() 读 USERPROFILE，两个都设才能真的隔离到临时目录
  process.env.HOME = home
  process.env.USERPROFILE = home
  for (const k of ['CLAUDE_CONFIG_DIR', 'CODEX_HOME', 'PI_CODING_AGENT_DIR']) delete process.env[k]
  try {
    const piDoc = path.join(home, '.pi/agent/AGENTS.md')
    const claudeDoc = path.join(home, '.claude/CLAUDE.md')
    const codexDoc = path.join(home, '.codex/AGENTS.md')
    for (const f of [piDoc, claudeDoc, codexDoc]) mkdirSync(path.dirname(f), { recursive: true })
    // 旧版本打开过「也写进全局文件」留下的样子：Pi 那份是面板写的、旁边有当初备份的用户文件；
    // Claude 那份面板写过、用户后来又改了；Codex 那份面板从没碰过
    writeFileSync(piDoc, '# 规则\n')
    writeFileSync(`${piDoc}.bak`, '用户自己的')
    writeFileSync(claudeDoc, '# 规则\n用户加的一行\n')
    writeFileSync(codexDoc, 'Codex 用户自己的，面板没写过')
    await writeJsonAtomic(dataPath('config/deploy-docs.json'), {
      [piDoc]: sha('# 规则\n'),
      [claudeDoc]: sha('# 规则\n'),
    })
    assert.equal(await globalDocFor('pi'), '', '没保存过部署设置时不带内置模板')
    // 旧配置里还留着 writeFiles、勾着技能：字段没了，照样读得进来
    const saved = DeployRun.parse({
      agentsMd: '# 规则\n',
      skills: ['grilling'],
      clis: ['claude', 'pi'],
      writeFiles: true,
    })
    assert.ok(!('writeFiles' in saved))
    const docs = await cleanupDocs('# 规则\n')
    assert.equal(readFileSync(piDoc, 'utf8'), '用户自己的', '面板写的删掉，换回当初备份的用户文件')
    assert.ok(!existsSync(`${piDoc}.bak`))
    assert.equal(readFileSync(claudeDoc, 'utf8'), '# 规则\n用户加的一行\n', '用户改过的留着')
    assert.equal(readFileSync(codexDoc, 'utf8'), 'Codex 用户自己的，面板没写过')
    assert.deepEqual(
      docs.map((d) => [d.cli, d.result, !!d.restored]),
      [
        ['claude', 'kept', false],
        ['pi', 'removed', true],
      ],
    )
    // 启动时带上（按保存的配置）：选了的 CLI 拿到正文，没选的拿不到；旧配置里 writeFiles 开着也照带
    await writeJsonAtomic(dataPath('config/deploy.json'), {
      agentsMd: '# 规则\n',
      clis: ['claude', 'pi'],
      writeFiles: true,
    })
    assert.equal(await globalDocFor('pi'), '# 规则')
    assert.equal(await globalDocFor('codex'), '')
    assert.ok(!existsSync(path.join(home, '.agents/skills')), '不碰 Agent 的技能目录')
    assert.deepEqual(await skillUpdates(['grilling']), { shared: [], deployed: [] }, '不再有手动更新')
  } finally {
    restoreEnv(old)
    rmSync(home, { recursive: true, force: true })
  }
})

test('全局说明只带用户自己写的：没写就是空；以前存下整份内置约束的读出来只剩用户加的，存盘不动（2026-12-23）', async () => {
  const home = mkdtempSync(path.join(tmpdir(), 'deploy-own-'))
  const old = { ...process.env }
  process.env.HOME = home
  process.env.USERPROFILE = home
  for (const k of ['CLAUDE_CONFIG_DIR', 'CODEX_HOME', 'PI_CODING_AGENT_DIR']) delete process.env[k]
  const FILE = dataPath('config/deploy.json')
  try {
    const api = deployApi({ startDoc: async () => new Response() })
    const shown = async () => ((await (await api.request('/')).json()) as DeployState).config.agentsMd
    const body = (agentsMd: string) => ({ agentsMd, skills: [], clis: ['pi'] })
    rmSync(FILE, { force: true })
    assert.equal(await shown(), '', '没保存过：页面上是空的，不预填内置约束')

    // 当时没改就点了保存的，和在后面加了自己的
    const mine = '## 我的约定\n- 注释用英文写\n'
    for (const [saved, want] of [
      [deployTemplate(), ''],
      [`${deployTemplate()}\n${mine}`, mine],
    ]) {
      await writeJsonAtomic(FILE, body(saved))
      assert.equal(await shown(), want)
      assert.equal(await globalDocFor('pi'), want.trim())
      assert.equal(JSON.parse(readFileSync(FILE, 'utf8')).agentsMd, saved, '存盘还是原来那份，退回旧版本照样能用')
    }
    // 以前写进 CLI 目录、没记过哈希的那份是整份正文：按存盘的原样认，不能因为读出来短了就清不掉
    const piDoc = path.join(home, '.pi/agent/AGENTS.md')
    const left = () => {
      mkdirSync(path.dirname(piDoc), { recursive: true })
      writeFileSync(piDoc, `${deployTemplate()}\n${mine}`)
    }
    left()
    assert.deepEqual(
      (await cleanupOldGlobalDocs()).map((d) => [d.path, d.result]),
      [[piDoc, 'removed']],
    )
    left()
    const res = await api.request('/run', { method: 'POST', body: JSON.stringify(body(mine)) })
    assert.equal(
      ((await res.json()) as { result: DeployResult }).result.docs[0].result,
      'removed',
      '保存成只剩自己写的，也认得改之前的那份',
    )
    assert.equal(JSON.parse(readFileSync(FILE, 'utf8')).agentsMd, mine)
  } finally {
    rmSync(FILE, { force: true })
    restoreEnv(old)
    rmSync(home, { recursive: true, force: true })
  }
})

test('AI 写全局说明：告诉它内置约束管了什么、不用重复，不再说会部署到用户目录、末尾附技能清单', () => {
  const p = globalDocPrompt({ content: '', request: '', cli: 'claude', model: '', effort: '' }, ['Claude Code'])
  assert.match(p, /^你在帮忙写一份全局说明文件 AGENTS\.md。/)
  assert.match(p, /已经带上通用约束，管了这几节：语言、[^\n]*安全边界。它们不用再写/)
  assert.doesNotMatch(p, /部署|用户目录|自动附在文件末尾/)
})

test('没有选技能时全局说明原样输出', () => {
  assert.equal(composeAgentsMd('# 规则\n\n', []), '# 规则\n')
  assert.equal(composeAgentsMd('', []), '')
})
