import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'

// 数据目录和 CLI 的配置目录都换成临时的：prepareAuth 会真的读写配置文件，不能碰本机配置
const dataDir = mkdtempSync(path.join(tmpdir(), 'agent-panel-api-env-'))
const claudeDir = mkdtempSync(path.join(tmpdir(), 'agent-panel-claude-'))
const codexDir = mkdtempSync(path.join(tmpdir(), 'agent-panel-codex-'))
process.env.AGENT_PANEL_DATA = dataDir
process.env.CLAUDE_CONFIG_DIR = claudeDir
process.env.CODEX_HOME = codexDir
mkdirSync(dataDir, { recursive: true })

const { ApiConfig } = await import('../shared/accounts.ts')
const { prepareAuth } = await import('./accounts.ts')
const { getSettings, saveSettings } = await import('./settings.ts')

const KEY = 'sk-xxxx-env-test'
const claudeFile = path.join(claudeDir, 'settings.json')
const codexFile = path.join(codexDir, 'config.toml')

async function useApi(cli: string, protocol: 'anthropic' | 'openai-responses', writeConfig: boolean) {
  const s = await getSettings()
  await saveSettings({
    ...s,
    apis: [
      ApiConfig.parse({
        id: 'relay',
        name: 'Relay',
        provider: 'relay',
        protocol,
        baseUrl: 'https://relay.example.com/v1',
        apiKey: KEY,
        models: ['m'],
      }),
    ],
    clis: {
      ...s.clis,
      [cli]: {
        ...s.clis[cli],
        enabled: true,
        authMode: 'api',
        apiId: 'relay',
        apiProtocol: protocol,
        apiWriteConfig: writeConfig,
      },
    },
  })
}

test('Claude Code：默认不写 settings.json，面板以前写进去的地址和密钥清掉，用户自己的配置保留', async () => {
  writeFileSync(
    claudeFile,
    JSON.stringify({
      theme: 'dark',
      env: { ANTHROPIC_BASE_URL: 'https://old.example.com', ANTHROPIC_API_KEY: 'old', FOO: '1' },
    }),
  )
  await useApi('claude', 'anthropic', false)
  await prepareAuth('claude')
  const data = JSON.parse(readFileSync(claudeFile, 'utf8'))
  assert.deepEqual(data, { theme: 'dark', env: { FOO: '1' } })
})

test('Claude Code：打开「也写进配置文件」才写地址和密钥', async () => {
  await useApi('claude', 'anthropic', true)
  await prepareAuth('claude')
  const data = JSON.parse(readFileSync(claudeFile, 'utf8'))
  assert.equal(data.env.ANTHROPIC_API_KEY, KEY)
  assert.equal(data.env.ANTHROPIC_BASE_URL, 'https://relay.example.com')
})

test('Codex：默认清掉 config.toml 里面板写的 provider 和密钥，别的配置保留', async () => {
  writeFileSync(
    codexFile,
    [
      'model_provider = "relay"',
      'approval_policy = "never"',
      '',
      '[model_providers.relay]',
      'name = "Relay"',
      'base_url = "https://old.example.com/v1"',
      `experimental_bearer_token = "old"`,
      '',
    ].join('\n'),
  )
  await useApi('codex', 'openai-responses', false)
  await prepareAuth('codex')
  const text = readFileSync(codexFile, 'utf8')
  assert.ok(!text.includes('experimental_bearer_token'), text)
  assert.ok(!text.includes('model_provider'), text)
  assert.ok(text.includes('approval_policy'), text)
  await useApi('codex', 'openai-responses', true)
  await prepareAuth('codex')
  assert.ok(readFileSync(codexFile, 'utf8').includes(KEY))
})
