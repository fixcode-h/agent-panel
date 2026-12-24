/** 面板启动 CLI 时关掉挂载进去的那一份（ADR 0113）：没挂载时什么都不加；挂着时该并进钩子设置的并进去 */
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import type { AgentMount } from '../../shared/mounts/ledger.ts'

const home = mkdtempSync(path.join(os.tmpdir(), 'ap-mount-off-'))
process.env.AGENT_PANEL_DATA = path.join(home, 'data')
process.env.HOME = home
process.env.USERPROFILE = home
for (const k of ['CLAUDE_CONFIG_DIR', 'CODEX_HOME', 'PI_CODING_AGENT_DIR']) delete process.env[k]

const { getCli } = await import('../../shared/clis.ts')
const { IN_PANEL_NOTE, LINKED_SKILLS_NOTE } = await import('../../shared/mounts/block.ts')
const { writeLedger } = await import('./ledger.ts')
const { mountNote, panelOff } = await import('./panel-off.ts')

const slash = (p: string) => p.replaceAll('\\', '/')
const doc = { kind: 'doc', file: '/x/AGENTS.md', hash: '', style: 'pointer' } as const
const mount = (o: Partial<AgentMount>): AgentMount => ({
  via: 'native',
  at: '',
  writes: [doc],
  created: [],
  clients: {},
  ...o,
})
const off = async (cli: string, hooks: string[] = [], extra: string[] = []) => {
  const p = await panelOff(getCli(cli)!)
  return { files: p.beside(hooks.map((x) => ({ path: x }))), args: await p.args(extra) }
}
const NONE = { files: [], args: [] }

test('没挂载、只有一段文字指路的：参数一个不加；旧挂法照旧用一句话叫它跳过', async () => {
  await writeLedger({ version: 2, agents: {} })
  for (const cli of ['claude', 'codex', 'pi']) {
    assert.deepEqual(await off(cli, ['/t/agent-panel-hooks.json']), NONE)
    assert.equal(await mountNote({ id: cli }), '')
  }
  await writeLedger({ version: 2, agents: { claude: mount({ via: 'doc' }), pi: mount({ via: 'doc' }) } })
  assert.deepEqual(await off('claude'), NONE)
  assert.equal(await mountNote({ id: 'claude' }), IN_PANEL_NOTE)
  assert.equal(await mountNote({ id: 'pi' }), IN_PANEL_NOTE)
})

test('Claude Code：有钩子设置就并进那一份，没有就单独传一份固定的', async () => {
  await writeLedger({ version: 2, agents: { claude: mount({}) } })
  const content = {
    enabledPlugins: { 'agent-panel@agent-panel': false },
    claudeMdExcludes: ['**/mount/claude/AGENTS.md'],
  }
  const hook = '/t/run/agent-panel-hooks.json'
  assert.deepEqual(await off('claude', ['/t/run/forward.mjs', hook], ['--settings', hook]), {
    files: [{ path: hook, content }],
    args: [],
  })
  // 钩子的设置没写成（参数里没有它）、起标题这类没装钩子的：单独传
  for (const hooks of [[hook], []]) {
    const { args } = await off('claude', hooks, ['--model', 'x'])
    assert.equal(args[0], '--settings')
    assert.deepEqual(JSON.parse(readFileSync(args[1], 'utf8')), content)
  }
  assert.equal(await mountNote({ id: 'claude' }), '', '约定在设置里关掉了，不用再说')
})

test('Codex：每个挂着的技能按链接下面的路径关；同一个目录 Pi 也读，用一句话叫它别用', async () => {
  const target = slash(path.join(home, 'data/mount/codex/skills'))
  for (const n of ['b', 'a']) {
    mkdirSync(`${target}/${n}`, { recursive: true })
    writeFileSync(`${target}/${n}/SKILL.md`, 'x')
  }
  const link = {
    kind: 'link',
    file: slash(path.join(home, '.agents/skills/agent-panel')),
    target,
    mode: 'link',
  } as const
  await writeLedger({ version: 2, agents: { codex: mount({ writes: [doc, link] }) } })
  const item = (n: string) => `{path="${link.file}/${n}/SKILL.md",enabled=false}`
  assert.deepEqual((await off('codex')).args, ['-c', `skills.config=[${item('a')},${item('b')}]`])
  assert.equal(await mountNote({ id: 'codex' }), IN_PANEL_NOTE)
  for (const cli of ['pi', 'commandcode']) assert.equal(await mountNote({ id: cli }), LINKED_SKILLS_NOTE)
  assert.equal(await mountNote({ id: 'claude' }), '')
})
