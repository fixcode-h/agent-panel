/**
 * 装到 Agent 的技能下线以后：没改过的换成接替的，改过的留着。
 * 数据目录和用户目录都换成临时的：store.ts 在模块顶层就算数据目录，要在 import 之前设好
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

const home = mkdtempSync(path.join(tmpdir(), 'retired-installs-'))
process.env.AGENT_PANEL_DATA = path.join(home, 'data')
process.env.HOME = home
process.env.USERPROFILE = home
mkdirSync(path.join(home, 'data', 'config'), { recursive: true })

const { treeHash } = await import('./installed-record.ts')
const { installedAgents, resetAgentInstallCache } = await import('./agent-install.ts')
const { replaceRetiredInstalls } = await import('./retired-installs.ts')
const { cleanupReport, cleanupSeen } = await import('../cli/outside-cleanup.ts')
const { trashRoot } = await import('./trash.ts')

const ledger = path.join(home, 'data', 'config', 'agent-installs.json')
const roots = { claude: path.join(home, '.claude', 'skills'), codex: path.join(home, '.agents', 'skills') }
const put = (agent: keyof typeof roots, name: string, text: string) => {
  const dir = path.join(roots[agent], name)
  mkdirSync(dir, { recursive: true })
  writeFileSync(path.join(dir, 'SKILL.md'), text)
  return dir
}
/** 账上的一条：当初装进去的内容是 text */
const row = (agent: keyof typeof roots, skill: string, text = `旧的 ${skill}`) => ({
  skill,
  agent,
  dir: path.join(roots[agent], skill),
  source: 'bundled',
  hash: treeHash([['SKILL.md', Buffer.from(text)]]),
  at: '2026-12-18T00:00:00.000Z',
})
const setLedger = (rows: object[]) => {
  writeFileSync(ledger, JSON.stringify(rows))
  resetAgentInstallCache()
}
const rows = () =>
  (JSON.parse(readFileSync(ledger, 'utf8')) as { agent: string; skill: string }[])
    .map((r) => `${r.agent}:${r.skill}`)
    .sort()
const trashed = () => {
  const dir = path.join(trashRoot(), 'agent-skills')
  return existsSync(dir) ? readdirSync(dir).flatMap((d) => readdirSync(path.join(dir, d))) : []
}

test('没改过的换成接替的、旧的进回收站；没有接替的只挪走；用户改过的留在原处；跑两次结果一样', async () => {
  put('claude', 'brainstorming', '旧的 brainstorming')
  put('claude', 'project-structure', '旧的 project-structure')
  put('claude', 'lua-architecture', '我改过的')
  setLedger([
    row('claude', 'brainstorming'),
    row('claude', 'project-structure'),
    row('claude', 'lua-architecture'),
    // 用户自己把目录删了的：只去掉账，不提示、也不替他装接替的
    row('claude', 'task-records'),
    row('claude', 'openspec'),
  ])
  await replaceRetiredInstalls()

  assert.match(readFileSync(path.join(roots.claude, 'grilling/SKILL.md'), 'utf8'), /^---\nname: grilling/)
  assert.ok(!existsSync(path.join(roots.claude, 'grilling/panel.md')), '和「安装到 Agent」装的一样，不带面板补充')
  assert.ok(!existsSync(path.join(roots.claude, 'brainstorming')))
  assert.ok(!existsSync(path.join(roots.claude, 'project-structure')))
  assert.deepEqual(trashed().sort(), ['brainstorming', 'project-structure'])
  assert.equal(readFileSync(path.join(roots.claude, 'lua-architecture/SKILL.md'), 'utf8'), '我改过的', '用户改过的不动')
  assert.ok(!existsSync(path.join(roots.claude, 'lua-code-style')), '他还在用自己那份，不另装一份重复的')
  assert.ok(!existsSync(path.join(roots.claude, 'project-documentation')))
  assert.deepEqual(rows(), ['claude:grilling', 'claude:openspec'], '没下线的那条账不动')
  assert.deepEqual((await installedAgents())['grilling'], ['claude'], '技能页能看到、能卸载')
  assert.deepEqual(
    (await cleanupReport()).map((i) => [i.kind, path.basename(i.path), i.result, i.into, i.stale]),
    [
      ['retired-skill', 'brainstorming', 'trashed', 'grilling', undefined],
      ['retired-skill', 'project-structure', 'trashed', undefined, undefined],
      ['retired-skill', 'lua-architecture', 'kept', 'lua-code-style', undefined],
    ],
  )

  // 再跑一次：账上没有下线的名字了，目录、账、提示都不变
  const before = [readFileSync(ledger, 'utf8'), readdirSync(roots.claude).sort().join(), (await cleanupReport()).length]
  resetAgentInstallCache()
  assert.deepEqual(await replaceRetiredInstalls(), [])
  assert.deepEqual(
    [readFileSync(ledger, 'utf8'), readdirSync(roots.claude).sort().join(), (await cleanupReport()).length],
    before,
  )
})

test('接替的已经在那里了：账上有的、用户自己放的同名技能都不碰，只挪走旧的', async () => {
  await cleanupSeen()
  put('codex', 'task-records', '旧的 task-records')
  put('codex', 'project-documentation', '用户自己写的')
  put('codex', 'verification-before-completion', '旧的 verification-before-completion')
  put('codex', 'project-testing', '装过的旧版')
  const testing = row('codex', 'project-testing', '装过的旧版')
  setLedger([row('codex', 'task-records'), row('codex', 'verification-before-completion'), testing])
  await replaceRetiredInstalls()
  assert.equal(readFileSync(path.join(roots.codex, 'project-documentation/SKILL.md'), 'utf8'), '用户自己写的')
  assert.equal(
    readFileSync(path.join(roots.codex, 'project-testing/SKILL.md'), 'utf8'),
    '装过的旧版',
    '装过的归用户，不顺手更新（ADR 0104）',
  )
  assert.deepEqual(readdirSync(roots.codex).sort(), ['project-documentation', 'project-testing'])
  assert.deepEqual(rows(), ['codex:project-testing'])
  // 那里的还是旧内容：不能告诉用户「换成了接替的」，要写明得自己更新
  assert.deepEqual(
    (await cleanupReport()).map((i) => [i.into, i.stale]),
    [
      ['project-documentation', true],
      ['project-testing', true],
    ],
  )
})

test('Agent 已经删掉了：没改过的旧副本照样收走，不装接替的', async () => {
  await cleanupSeen()
  const dir = put('claude', 'brainstorming', '旧的 brainstorming')
  setLedger([{ ...row('claude', 'brainstorming'), agent: 'gone-cli' }])
  await replaceRetiredInstalls()
  assert.ok(!existsSync(dir))
  assert.deepEqual(rows(), [])
  assert.equal((await cleanupReport())[0].into, undefined, '没装接替的，提示不能说换成了它')
})

test('接替的已经跟着挂载带给它了：只收走旧的，不再装一份重复的', async () => {
  await cleanupSeen()
  const mounts = path.join(home, 'data/config/agent-mounts.json')
  const skill = path.join(home, 'data/mount/claude/agent-panel/skills/grilling')
  mkdirSync(skill, { recursive: true })
  writeFileSync(path.join(skill, 'SKILL.md'), '挂着的')
  writeFileSync(mounts, JSON.stringify({ version: 2, agents: { claude: { via: 'native', at: '', writes: [] } } }))
  rmSync(path.join(roots.claude, 'grilling'), { recursive: true, force: true })
  put('claude', 'brainstorming', '旧的 brainstorming')
  setLedger([row('claude', 'brainstorming')])
  await replaceRetiredInstalls()
  assert.equal(existsSync(path.join(roots.claude, 'brainstorming')), false)
  assert.equal(existsSync(path.join(roots.claude, 'grilling')), false)
  assert.deepEqual(rows(), [])
  assert.deepEqual(
    (await cleanupReport()).map((i) => [i.into, i.stale]),
    [['grilling', undefined]],
  )
})
