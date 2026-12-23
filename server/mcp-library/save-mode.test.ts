import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { CLIS } from '../../shared/clis.ts'
import { Settings } from '../../shared/schema.ts'

// 数据目录在加载 store 时就定死、CLI 的配置按 HOME 找：都指到临时目录再加载被测模块
const root = mkdtempSync(path.join(tmpdir(), 'mcp-save-'))
process.on('exit', () => rmSync(root, { recursive: true, force: true }))
process.env.AGENT_PANEL_DATA = root
process.env.HOME = root
process.env.USERPROFILE = root
for (const k of ['CLAUDE_CONFIG_DIR', 'CODEX_HOME', 'PI_CODING_AGENT_DIR']) delete process.env[k]
writeFileSync(
  path.join(root, 'settings.json'),
  JSON.stringify(
    Settings.parse({
      language: 'zh',
      clis: Object.fromEntries(CLIS.map((c) => [c.id, { enabled: !!c.mcpStore }])),
    }),
  ),
)
// 用户在 Claude Code 里自己加的一条
writeFileSync(
  path.join(root, '.claude.json'),
  JSON.stringify({ mcpServers: { sentry: { type: 'http', url: 'https://mcp.example/mcp' } } }),
)
const { mcpApi } = await import('../mcp-store.ts')
const { projectMcpApi } = await import('../projects/mcp.ts')
const { loadProjectMcp } = await import('./file.ts')
const { setLang } = await import('../../shared/i18n.ts')
setLang('zh')

const library = mcpApi()
const project = projectMcpApi({ projectPath: async () => root, enableMcp: async () => {} })
/** 从「MCP 工具」页、项目的「技能与 MCP」页各存一次：同一个库，规矩也要一样 */
const entrances = [
  ['MCP 工具页', (name: string, body: object) => put(library, `/${name}`, body)],
  ['项目页', (name: string, body: object) => put(project, `/${name}?projectId=p1`, body)],
] as const

async function put(
  app: { request: (url: string, init: RequestInit) => Response | Promise<Response> },
  url: string,
  body: object,
) {
  const r = await app.request(url, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
  return { status: r.status, error: ((await r.json()) as { error?: string }).error ?? '' }
}
const sv = (command: string, env = {}) => ({ transport: 'stdio', command, args: [], env, url: '', headers: {} })

test('新建 MCP 工具遇到同名：两个入口都报错，原来那条连同环境变量一个字不动；改已有的照常保存', async () => {
  const [, first] = entrances[0]
  const made = await first('playwright', {
    mode: 'create',
    server: sv('npx', { MY_TOKEN: 'your-api-key' }),
    clis: ['claude'],
  })
  assert.equal(made.status, 200, made.error)
  const before = (await loadProjectMcp()).playwright

  for (const [where, save] of entrances) {
    const dup = await save('playwright', { mode: 'create', server: sv('node'), clis: ['claude', 'codex'] })
    assert.equal(dup.status, 400, `${where}：新建同名应该被拦`)
    assert.match(dup.error, /已经有「playwright」/, where)
    assert.deepEqual((await loadProjectMcp()).playwright, before, `${where}：原来的条目不变`)

    // Agent 自己配置里的同名也算：列表上看得到它，新建会把它盖住
    const own = await save('sentry', { mode: 'create', server: sv('node'), clis: ['claude'] })
    assert.equal(own.status, 400, where)
    assert.match(own.error, /Agent 自己的配置/, where)

    // 没写明新建还是修改（更新前打开的旧页面）：不猜，也不写
    const old = await save('playwright', { server: sv('node'), clis: ['claude'] })
    assert.equal(old.status, 400, where)
    assert.match(old.error, /刷新/, where)
    assert.deepEqual((await loadProjectMcp()).playwright, before, where)
  }

  for (const [where, save] of entrances) {
    const r = await save('playwright', { mode: 'update', server: sv(where, { MY_TOKEN: 'sk-xxxx' }), clis: ['codex'] })
    assert.equal(r.status, 200, r.error)
    const now = (await loadProjectMcp()).playwright
    assert.deepEqual([now.server.command, now.server.env, now.clis], [where, { MY_TOKEN: 'sk-xxxx' }, ['codex']])
  }
  assert.deepEqual(Object.keys(await loadProjectMcp()), ['playwright'])
})
