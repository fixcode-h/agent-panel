/**
 * 面板启动 CLI 时关掉插件给面板外用的入口：面板对话已经直接挂着同一套工具，不能再出现一份。
 * 运行：npm run test:unit
 */
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { getCli } from '../../shared/clis.ts'

const home = mkdtempSync(path.join(tmpdir(), 'plugin-entry-'))
process.env.AGENT_PANEL_DATA = path.join(home, 'data')
process.env.HOME = home
process.env.USERPROFILE = home
for (const k of ['CLAUDE_CONFIG_DIR', 'CODEX_HOME', 'PI_CODING_AGENT_DIR']) delete process.env[k]
const { injectable, pluginEntryOffArgs } = await import('./plugin-entries.ts')
const { saveProjectMcp } = await import('./file.ts')
const { McpServer } = await import('../../shared/library.ts')

const codex = getCli('codex')!
const config = path.join(home, '.codex/config.toml')
mkdirSync(path.dirname(config), { recursive: true })

test('Codex：带插件标记的条目逐条关掉，用户自己装的不动；没有配置文件时什么都不加', async () => {
  assert.deepEqual(await pluginEntryOffArgs(codex), [])
  writeFileSync(
    config,
    [
      '[mcp_servers.gptimage]',
      'command = "node"',
      'args = ["host.mjs"]',
      '[mcp_servers.gptimage.env]',
      'AGENT_PANEL_PLUGIN_ENTRY = "gpt-image"',
      '[mcp_servers.mine]',
      'command = "npx"',
      '',
    ].join('\n'),
  )
  assert.deepEqual(await pluginEntryOffArgs(codex), ['-c', 'mcp_servers.gptimage.enabled=false'])
})

test('收进面板时留在 Codex 配置里的那份：这一轮没带就关掉，带了、或者名字是面板自己的服务就不关', async () => {
  writeFileSync(config, '[mcp_servers.sentry]\nurl = "https://mcp.example/mcp"\n[mcp_servers.mine]\ncommand = "npx"\n')
  const server = McpServer.parse({ name: 'sentry', transport: 'http', url: 'https://mcp.example/mcp' })
  await saveProjectMcp({ sentry: { server, clis: [], activation: 'global' } })
  // 远程地址的条目不能带 command，Codex 会报错起不来
  assert.deepEqual(await pluginEntryOffArgs(codex), ['-c', 'mcp_servers.sentry.enabled=false'])
  assert.deepEqual(await pluginEntryOffArgs(codex, ['sentry']), [])
  // 面板里改成了本地进程：两份的字段会合到一起，Codex 起不来，这一轮不带
  const local = McpServer.parse({ name: 'sentry', transport: 'stdio', command: 'npx' })
  const other = McpServer.parse({ name: 'docs', transport: 'stdio', command: 'npx' })
  assert.deepEqual(await injectable(codex, [server, other]), [server, other])
  assert.deepEqual(await injectable(codex, [local, other]), [other])
  assert.deepEqual(await injectable(getCli('claude')!, [local]), [local])
})

test('会把环境变量传给 MCP 服务的 CLI 不用关：入口的程序看到 AGENT_PANEL_RUN 自己不给工具', async () => {
  assert.deepEqual(await pluginEntryOffArgs(getCli('claude')!), [])
})
