import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

// 数据目录和 Pi 的配置目录都换成临时的，不碰本机配置
process.env.AGENT_PANEL_DATA = mkdtempSync(path.join(tmpdir(), 'legacy-cleanup-'))
const pi = mkdtempSync(path.join(tmpdir(), 'legacy-cleanup-pi-'))
process.env.PI_CODING_AGENT_DIR = pi
const data = process.env.AGENT_PANEL_DATA
const json = (file: string) => JSON.parse(readFileSync(file, 'utf8'))
const docs = { name: 'docs', transport: 'stdio', command: 'npx', args: ['docs-mcp'], env: {}, url: '', headers: {} }

writeFileSync(
  path.join(data, 'settings.json'),
  JSON.stringify({
    apis: [
      {
        id: 'a1',
        name: 'relay',
        protocol: 'openai-chat',
        baseUrl: 'https://r.example.com/v1',
        apiKey: 'k',
        models: ['m'],
      },
    ],
    clis: { pi: { enabled: true, authMode: 'api', apiId: 'a1' } },
  }),
)
// 旧版本写进 Pi 目录的：面板的提供方（密钥是面板变量的引用）、按模型的默认强度、MCP 库里的条目
writeFileSync(
  path.join(pi, 'models.json'),
  JSON.stringify({
    providers: {
      relay: { baseUrl: 'https://r.example.com/v1', api: 'openai-completions', apiKey: '$AGENT_PANEL_API_KEY' },
      mine: { baseUrl: 'https://mine.example.com/v1', api: 'openai-completions', apiKey: '$MY_KEY' },
    },
  }),
)
writeFileSync(
  path.join(pi, 'settings.json'),
  JSON.stringify({ theme: 'dark', modelThinkingLevels: { 'relay/m': 'high', 'mine/x': 'low' } }),
)
writeFileSync(
  path.join(pi, 'mcp.json'),
  JSON.stringify({
    mcpServers: {
      docs: { command: 'npx', args: ['docs-mcp'] },
      // 和库里同名但用户改过：不动
      search: { command: 'npx', args: ['search-mcp', '--mine'] },
      own: { url: 'https://own.example.com/mcp' },
    },
  }),
)
mkdirSync(path.join(data, 'config'), { recursive: true })
writeFileSync(
  path.join(data, 'config', 'mcp-library.json'),
  JSON.stringify({
    servers: {
      docs: { server: docs, clis: ['pi'] },
      search: { server: { ...docs, name: 'search', args: ['search-mcp'] }, clis: ['pi'] },
    },
  }),
)

const { cleanFallbackMcpCopies, cleanLegacyApiProviders } = await import('./legacy-cleanup.ts')

test('升级清理：Pi 配置里面板写的提供方搬到面板目录，用户自己的提供方和设置留着', async () => {
  const items = await cleanLegacyApiProviders()
  assert.deepEqual(items, [{ kind: 'api-provider', path: path.join(pi, 'models.json'), result: 'removed', count: 1 }])
  assert.deepEqual(Object.keys(json(path.join(pi, 'models.json')).providers), ['mine'])
  assert.deepEqual(json(path.join(pi, 'settings.json')), { theme: 'dark', modelThinkingLevels: { 'mine/x': 'low' } })
  // 面板目录里已经有这份：清掉旧的之后 Pi 照样拿得到（经扩展）
  const mine = json(path.join(data, 'cli-config', 'pi', 'models.json')).providers.relay
  assert.equal(mine.baseUrl, 'https://r.example.com/v1')
  assert.equal(mine.apiKey, '$AGENT_PANEL_API_KEY')
  // 再跑一次没有可清的
  assert.deepEqual(await cleanLegacyApiProviders(), [])
})

test('升级清理：Pi 的 mcp.json 里和面板库同名且内容一样的删掉，改过的和用户自己配的不动', async () => {
  const items = await cleanFallbackMcpCopies()
  assert.deepEqual(items, [{ kind: 'mcp-copy', path: path.join(pi, 'mcp.json'), result: 'removed', count: 1 }])
  assert.deepEqual(Object.keys(json(path.join(pi, 'mcp.json')).mcpServers), ['search', 'own'])
})
