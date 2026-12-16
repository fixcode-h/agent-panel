import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'

// 数据目录和 Pi 的配置目录都换成临时的
const dir = mkdtempSync(path.join(tmpdir(), 'agent-panel-thinking-'))
const pi = path.join(dir, 'pi')
process.env.AGENT_PANEL_DATA = path.join(dir, 'data')
process.env.PI_CODING_AGENT_DIR = pi
mkdirSync(process.env.AGENT_PANEL_DATA, { recursive: true })
mkdirSync(pi, { recursive: true })
writeFileSync(
  path.join(process.env.AGENT_PANEL_DATA, 'settings.json'),
  JSON.stringify({
    apis: [
      {
        id: 'a1',
        name: 'tokenapi',
        protocol: 'openai-responses',
        baseUrl: 'https://tokenapi.example.com/v1',
        apiKey: 'k',
        models: ['gpt-6.1-sol', 'gpt-5.6-sol', 'custom-x'],
        modelEfforts: { 'gpt-5.6-sol': 'high', 'custom-x': 'low' },
      },
    ],
    clis: { pi: { enabled: true, authMode: 'api', apiId: 'a1' } },
  }),
  'utf8',
)
// 用户自己的 Pi 设置原样保留
writeFileSync(
  path.join(pi, 'settings.json'),
  JSON.stringify({
    theme: 'dark',
    modelThinkingLevels: { 'other/m': 'low', 'tokenapi/old-model': 'high' },
  }),
  'utf8',
)

const { applyApiToClis } = await import('../accounts.ts')

test('一键更新给 Pi 写思考强度：每档取值表写进面板目录的模型表，Pi 自己的设置不动', async () => {
  assert.deepEqual(await applyApiToClis('a1'), ['pi'])
  // 模型表写在面板自己的目录里（由扩展登记给 Pi），不写 Pi 的 models.json
  const models = JSON.parse(
    readFileSync(path.join(process.env.AGENT_PANEL_DATA!, 'cli-config', 'pi', 'models.json'), 'utf8'),
  )
  const list = models.providers.tokenapi.models as Record<string, unknown>[]
  const sol = list.find((m) => m.id === 'gpt-6.1-sol')!
  assert.equal(sol.reasoning, true)
  // 目录里 gpt-6.1-sol 支持 low~max：xhigh、max 要写出来 Pi 才认，minimal 写 null
  assert.deepEqual(sol.thinkingLevelMap, {
    minimal: null,
    low: 'low',
    medium: 'medium',
    high: 'high',
    xhigh: 'xhigh',
    max: 'max',
  })
  // 目录里不认识的模型不动
  const custom = list.find((m) => m.id === 'custom-x')!
  assert.equal(custom.thinkingLevelMap, undefined)

  const settings = JSON.parse(readFileSync(path.join(pi, 'settings.json'), 'utf8'))
  assert.equal(settings.theme, 'dark')
  // Pi 自己的设置不动：按模型的默认强度以前写在这里，是为了在终端里直接用 Pi 时和面板一致，现在两边分开
  assert.deepEqual(settings.modelThinkingLevels, { 'other/m': 'low', 'tokenapi/old-model': 'high' })
  assert.deepEqual(readdirSync(pi), ['settings.json'])
})
