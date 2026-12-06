import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { CLIS } from '../../shared/clis.ts'
import type { McpServer } from '../../shared/library.ts'
import { manualInstall, shellArg } from '../../shared/mcp-library/manual.ts'
import type { ExternalMcpView } from '../../shared/mcp-library/external.ts'
import { externalMcpApi, registerExternalMcp, type ExternalMcpClient } from './external.ts'

// 各 CLI 的全局配置都按 HOME 找：放进临时目录，不碰本机
const home = mkdtempSync(path.join(tmpdir(), 'ext-mcp-'))
process.env.HOME = home
for (const k of ['CLAUDE_CONFIG_DIR', 'CODEX_HOME', 'PI_CODING_AGENT_DIR']) delete process.env[k]

const server = (key: string): McpServer => ({
  name: 'x',
  transport: 'stdio',
  command: '/usr/bin/node',
  args: ['/data/host.mjs'],
  env: { KEY: key },
  url: '',
  headers: {},
})

function fakeProvider() {
  const clients = new Map<string, ExternalMcpClient>()
  let n = 0
  return registerExternalMcp({
    source: 'plugin:fake',
    name: 'fakeimg',
    clients: () => [...clients.values()],
    issue: (name, clis) => {
      const c = { id: `k${++n}`, name, clis }
      clients.set(c.id, c)
      return c
    },
    server: (id) => (clients.has(id) ? server(id) : undefined),
    setClis: (id, clis) => void (clients.get(id)!.clis = clis),
    revoke: (id) => {
      const c = clients.get(id)
      clients.delete(id)
      return c
    },
  })
}

test('手动安装：命令按 CLI 定义的模板拼，带空格的路径加双引号；Codex 给 TOML、Command Code 的类型字段叫 transport', () => {
  const sv = { ...server('k1'), name: 'gptimage', args: ['C:\\Users\\me\\My Data\\host.mjs'] }
  const def = (id: string) => CLIS.find((d) => d.id === id)! as Parameters<typeof manualInstall>[0]
  const claude = manualInstall(def('claude'), sv, '~/.claude.json')
  assert.equal(
    claude.command,
    'claude mcp add --scope user -e KEY=k1 gptimage -- /usr/bin/node "C:\\Users\\me\\My Data\\host.mjs"',
  )
  assert.equal(JSON.parse(claude.snippet).mcpServers.gptimage.type, 'stdio')
  const codex = manualInstall(def('codex'), sv, '~/.codex/config.toml')
  assert.match(codex.command!, /^codex mcp add gptimage --env KEY=k1 -- /)
  assert.match(codex.snippet, /^\[mcp_servers\.gptimage\]\ncommand = "\/usr\/bin\/node"/)
  assert.match(codex.snippet, /\[mcp_servers\.gptimage\.env\]\nKEY = "k1"/)
  const cc = manualInstall(def('commandcode'), sv, '~/.commandcode/mcp.json')
  assert.equal(JSON.parse(cc.snippet).mcpServers.gptimage.transport, 'stdio')
  assert.match(cc.command!, /^cmdc mcp add --scope user --env KEY=k1 gptimage -- /)
  // Pi 没有加 MCP 的命令，只给配置片段
  assert.equal(manualInstall(def('pi'), sv, '~/.pi/agent/mcp.json').command, undefined)
  assert.equal(shellArg('a"b'), '"a\\"b"')
})

test('一键接入写进 CLI 全局配置、认得出是哪个接入方；撤销只删带这个凭据的条目', async () => {
  const off = fakeProvider()
  const app = externalMcpApi()
  const post = (url: string, body: unknown = {}) =>
    app.request(url, { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json' } })
  const src = '/' + encodeURIComponent('plugin:fake')
  try {
    const view = async (r: Response | Promise<Response>) => (await (await r).json()) as ExternalMcpView
    let v = await view(post(`${src}/install`, { cli: 'claude' }))
    const claude = v.clis.find((c) => c.id === 'claude')!
    assert.equal(claude.state, 'ours')
    const file = path.join(home, '.claude.json')
    assert.equal(JSON.parse(readFileSync(file, 'utf8')).mcpServers.fakeimg.env.KEY, claude.client)

    // 手动安装：不写文件，给每个能管的 CLI 和「其他 Agent」各一份
    const m = (await (await post(`${src}/manual`, { name: '公司电脑' })).json()) as {
      manual: { cli: string }[]
      view: ExternalMcpView
    }
    assert.deepEqual(
      m.manual.map((x: { cli: string }) => x.cli),
      [...CLIS.filter((d) => d.mcpStore).map((d) => d.id), ''],
    )
    assert.equal(m.view.clients.length, 2)

    // 用户把条目改成别的：算「同名条目」，撤销时不动它
    const root = JSON.parse(readFileSync(file, 'utf8'))
    root.mcpServers.fakeimg.env.KEY = 'mine'
    writeFileSync(file, JSON.stringify(root))
    v = await view(app.request(src))
    assert.equal(v.clis.find((c) => c.id === 'claude')?.state, 'other')
    v = await view(post(`${src}/clients/${claude.client}/revoke`))
    assert.equal(v.clients.length, 1)
    assert.equal(JSON.parse(readFileSync(file, 'utf8')).mcpServers.fakeimg.env.KEY, 'mine')

    // 没登记的来源回明确的错误
    const r = await app.request('/' + encodeURIComponent('plugin:none'))
    assert.equal(r.status, 400)
  } finally {
    off()
  }
})
