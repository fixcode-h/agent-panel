import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { CLIS } from '../../shared/clis.ts'
import { McpServer } from '../../shared/library.ts'
import { Settings } from '../../shared/schema.ts'

// 数据目录在加载 store 时就定死、CLI 的配置按 HOME 找：都指到临时目录再加载被测模块
const root = mkdtempSync(path.join(tmpdir(), 'mcp-own-'))
process.on('exit', () => rmSync(root, { recursive: true, force: true }))
process.env.AGENT_PANEL_DATA = path.join(root, 'data')
process.env.HOME = root
process.env.USERPROFILE = root
for (const k of ['CLAUDE_CONFIG_DIR', 'CODEX_HOME', 'PI_CODING_AGENT_DIR']) delete process.env[k]
mkdirSync(path.join(root, 'data/config'), { recursive: true })
mkdirSync(path.join(root, '.codex'))
writeFileSync(
  path.join(root, 'data/settings.json'),
  JSON.stringify(
    Settings.parse({ language: 'zh', clis: Object.fromEntries(CLIS.map((c) => [c.id, { enabled: !!c.mcpStore }])) }),
  ),
)
const { adoptMcpEntry, deleteMcpEntry, mcpOverview, saveMcpEntry } = await import('../mcp-store.ts')

const claudeFile = path.join(root, '.claude.json')
const codexFile = path.join(root, '.codex/config.toml')
const docs = { type: 'stdio', command: 'npx', args: ['-y', 'docs-mcp'] }
const CLAUDE = JSON.stringify({ numStartups: 3, mcpServers: { docs } }, null, 2)
const CODEX = '# 我的\n[mcp_servers.docs]\ncommand = "npx"\nargs = ["-y", "docs-mcp"]\n'
const reset = () => {
  writeFileSync(claudeFile, CLAUDE)
  writeFileSync(codexFile, CODEX)
  rmSync(path.join(root, 'data/config/mcp-library.json'), { force: true })
  rmSync(path.join(root, 'data/config/agent-mounts.json'), { force: true })
}
const untouched = (why: string) => {
  assert.equal(readFileSync(claudeFile, 'utf8'), CLAUDE, why)
  assert.equal(readFileSync(codexFile, 'utf8'), CODEX, why)
}
const find = async (name: string) => (await mcpOverview()).servers.find((s) => s.name === name)

test('收进面板只复制：改、删面板里那条也不动 Agent 自己配置里的，终端里照常用', async () => {
  reset()
  assert.equal((await find('docs'))?.own, true)
  await adoptMcpEntry('docs')
  untouched('收进面板')
  let e = await find('docs')
  assert.deepEqual(
    [e?.own, e?.clis, e?.alsoIn, e?.ownIn],
    [undefined, ['claude', 'codex'], ['claude', 'codex'], undefined],
  )

  // 面板里改了：外面那份还是原来的，标成不一样
  const sv = McpServer.parse({ name: 'docs', transport: 'stdio', command: 'npx', args: ['-y', 'docs-mcp@2'] })
  await saveMcpEntry(sv, ['claude', 'codex'], { mode: 'update' })
  untouched('在面板里改')
  e = await find('docs')
  assert.deepEqual([e?.alsoIn, e?.ownIn], [undefined, ['claude', 'codex']])

  await deleteMcpEntry('docs')
  untouched('从面板里删')
  assert.equal((await find('docs'))?.own, true, '变回 Agent 自己配置里的')
})

test('面板自己写进 Agent 配置的不当成用户装的：挂载的几条、插件给面板外用的入口', async () => {
  reset()
  writeFileSync(
    codexFile,
    `${CODEX}\n[mcp_servers."my tool"]\ncommand = "a"\n\n[mcp_servers.gptimage]\ncommand = "node"\n\n[mcp_servers.gptimage.env]\nAGENT_PANEL_PLUGIN_ENTRY = "gpt-image"\n`,
  )
  const names = async () => (await mcpOverview()).servers.map((s) => s.name).sort()
  // 没有账：同样的表是用户自己写的
  assert.deepEqual(await names(), ['docs', 'my tool'])
  const write = { kind: 'toml-table', file: codexFile, table: 'mcp_servers."my tool"', text: '' }
  const mount = { via: 'native', at: '', writes: [write] }
  writeFileSync(
    path.join(root, 'data/config/agent-mounts.json'),
    JSON.stringify({ version: 2, agents: { codex: mount } }),
  )
  assert.deepEqual(await names(), ['docs'])
})
