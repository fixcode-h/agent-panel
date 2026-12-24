/**
 * 同一台电脑换成空的数据目录、再导入自己的备份：备份里记着装过哪些技能、挂载过哪些 Agent 的账本，
 * 和现在的样子对得上的接着用，对不上的不认；本机有自己的账本时照旧用本机的
 */
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { after, test } from 'node:test'

const HOME = mkdtempSync(path.join(tmpdir(), 'agent-panel-ledgers-'))
const DATA = path.join(HOME, 'data')
process.env.AGENT_PANEL_DATA = DATA
process.env.HOME = HOME
process.env.USERPROFILE = HOME
for (const k of ['CLAUDE_CONFIG_DIR', 'CODEX_HOME', 'PI_CODING_AGENT_DIR']) delete process.env[k]
mkdirSync(DATA, { recursive: true })
writeFileSync(
  path.join(DATA, 'settings.json'),
  JSON.stringify({ language: 'zh', clis: { claude: { enabled: true }, codex: { enabled: true } } }),
)
after(() => rmSync(HOME, { recursive: true, force: true }))

const { swapData } = await import('./import.ts')
const { agentSkillRows, installToAgent, uninstallFromAgent } = await import('../skills/agent-install.ts')
const { mountAgent, mountsState, unmountAgent } = await import('../mounts/index.ts')
const { brokenProblems } = await import('../../shared/mounts/schema.ts')

const INSTALLS = 'config/agent-installs.json'
const MOUNTS = 'config/agent-mounts.json'
const claude = path.join(HOME, '.claude')
const read = (rel: string) => JSON.parse(readFileSync(path.join(DATA, rel), 'utf8'))

/** 把 backup 里的账本当成一份备份导入 */
const load = (backup: Record<string, unknown>) =>
  swapData({
    why: 'import',
    kinds: ['config'],
    paths: ['config'],
    fill: async (root) => {
      mkdirSync(path.join(root, 'config'), { recursive: true })
      for (const [rel, v] of Object.entries(backup)) writeFileSync(path.join(root, rel), JSON.stringify(v))
    },
  })
const installed = async (skill: string) =>
  (await agentSkillRows(skill)).filter((r) => r.recorded).map((r) => [r.agent, r.state])

test('换空目录再导入自己的备份：对得上的账接着用，能卸载、能卸下；改过的、写着别处的不认', async () => {
  mkdirSync(claude, { recursive: true })
  mkdirSync(path.join(HOME, '.codex'), { recursive: true })
  for (const skill of ['grilling', 'project-testing', 'coding-standards'])
    await installToAgent({ skill, agent: 'claude' })
  await mountAgent('claude')
  await mountAgent('codex')
  const installs = read(INSTALLS)
  const mounts = read(MOUNTS)
  // 装出去以后改过一份；另一份的账被写成指向用户自己的目录
  writeFileSync(path.join(claude, 'skills/project-testing/SKILL.md'), '我改的')
  const elsewhere = path.join(HOME, 'my-notes')
  mkdirSync(elsewhere)
  const forged = installs.map((r: { skill: string }) =>
    r.skill === 'coding-standards' ? { ...r, dir: elsewhere, hash: '' } : r,
  )
  writeFileSync(path.join(HOME, '.codex/AGENTS.md'), '# 换成了我自己写的\n')

  // 新的空数据目录
  rmSync(path.join(DATA, 'config'), { recursive: true })
  const backup = { [INSTALLS]: forged, [MOUNTS]: mounts, 'config/outside-writes.json': { x: 1 } }
  await load(backup)
  assert.deepEqual(await installed('grilling'), [['claude', 'same']])
  assert.deepEqual(await installed('project-testing'), [], '改过的不接')
  assert.deepEqual(await installed('coding-standards'), [], '目录对不上的不接')
  await uninstallFromAgent({ skill: 'grilling', agent: 'claude' })
  assert.ok(!existsSync(path.join(claude, 'skills/grilling')))
  assert.ok(existsSync(elsewhere))
  const rows = Object.fromEntries((await mountsState()).agents.map((r) => [r.cli, r]))
  assert.deepEqual([rows.claude.status, rows.codex.status], ['mounted', 'broken'])
  assert.deepEqual(
    // 自动保护的钩子还没在 Codex 里点信任，不算坏
    brokenProblems(rows.codex.problems).map((p) => p.code),
    ['missing'],
    '那一段被用户删了、技能链接还在：接过来，但不替他写回去',
  )
  await unmountAgent('codex')
  assert.equal(readFileSync(path.join(HOME, '.codex/AGENTS.md'), 'utf8'), '# 换成了我自己写的\n')
  await unmountAgent('claude')
  assert.ok(!existsSync(path.join(claude, 'CLAUDE.md')), '挂载前没有这个文件')
  assert.ok(!existsSync(path.join(DATA, 'config/outside-writes.json')), '没法核对的照旧不带')

  // 本机有自己的账本（刚才卸载时写下的空账）：再导入一次还是用本机的
  await installToAgent({ skill: 'coding-standards', agent: 'codex' })
  const own = read(INSTALLS)
  await load({ [INSTALLS]: installs })
  assert.deepEqual(read(INSTALLS), own)
})

test('备份里的账本坏了：当成没有，导入照样完成', async () => {
  rmSync(path.join(DATA, 'config'), { recursive: true })
  await load({ [INSTALLS]: 'x', [MOUNTS]: [null] })
  assert.ok(!existsSync(path.join(DATA, INSTALLS)))
  assert.ok(!existsSync(path.join(DATA, MOUNTS)))
})
