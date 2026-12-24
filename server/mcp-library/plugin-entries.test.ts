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
process.env.HOME = home
process.env.USERPROFILE = home
for (const k of ['CLAUDE_CONFIG_DIR', 'CODEX_HOME', 'PI_CODING_AGENT_DIR']) delete process.env[k]
const { pluginEntryOffArgs } = await import('./plugin-entries.ts')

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
  assert.deepEqual(await pluginEntryOffArgs(codex), ['-c', "mcp_servers.gptimage={command='node',enabled=false}"])
})

test('会把环境变量传给 MCP 服务的 CLI 不用关：入口的程序看到 AGENT_PANEL_RUN 自己不给工具', async () => {
  assert.deepEqual(await pluginEntryOffArgs(getCli('claude')!), [])
})
