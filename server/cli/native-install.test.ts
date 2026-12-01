import assert from 'node:assert/strict'
import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'

// HOME 换成临时目录：原生版按 ~/.local/bin/claude 认，不能碰本机的
const home = mkdtempSync(path.join(tmpdir(), 'agent-panel-native-'))
process.env.HOME = home
process.env.USERPROFILE = home

const { forgetNativeCommand, nativeCommand } = await import('./source.ts')
const { installPlan } = await import('../install.ts')
const { cliSettings } = await import('../../shared/settings.ts')
const { CliSettings, Settings } = await import('../../shared/schema.ts')

const bin = path.join(home, '.local', 'bin', process.platform === 'win32' ? 'claude.exe' : 'claude')
const job = (cli: string) => ({
  id: 'j',
  cli,
  action: 'install' as const,
  status: 'running' as const,
  log: '',
  command: '',
})

test('Claude Code 没装时默认用官方原生安装脚本，其他 CLI 仍用 npm', () => {
  const plan = installPlan(job('claude'), '@anthropic-ai/claude-code')
  assert.ok(plan !== 'native-remove')
  assert.ok(plan.proxy, '安装脚本要下载，按面板的代理设置走')
  assert.match(plan.text, /claude\.ai\/install\.(sh|ps1)/)
  // 面板自己下载原生版（进度、取消、连不上改用 npm），官方命令留给用户复制去终端跑
  assert.ok(plan.release?.base.startsWith('https://'))
  const codex = installPlan(job('codex'), '@openai/codex')
  assert.ok(codex !== 'native-remove')
  assert.match(codex.text, /^npm install -g @openai\/codex@latest/)
})

test('识别时优先原生版：~/.local/bin/claude 存在就用它，用户填了命令以用户的为准', () => {
  forgetNativeCommand()
  assert.equal(nativeCommand('claude'), undefined)
  assert.equal(cliSettings(Settings.parse({}), 'claude').command, 'claude')
  mkdirSync(path.dirname(bin), { recursive: true })
  writeFileSync(bin, '#!/bin/sh\n')
  chmodSync(bin, 0o755)
  forgetNativeCommand()
  assert.equal(nativeCommand('claude'), bin)
  assert.equal(cliSettings(Settings.parse({}), 'claude').command, bin)
  const own = Settings.parse({ clis: { claude: CliSettings.parse({ command: '/opt/my/claude' }) } })
  assert.equal(cliSettings(own, 'claude').command, '/opt/my/claude')
  // 没有原生安装方式的 CLI 不受影响
  assert.equal(nativeCommand('codex'), undefined)
})
