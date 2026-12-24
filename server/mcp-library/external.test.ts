import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { CLIS } from '../../shared/clis.ts'
import type { McpServer } from '../../shared/library.ts'
import { manualInstall, shellArg } from '../../shared/mcp-library/manual.ts'
import type { ExternalMcpView } from '../../shared/mcp-library/external.ts'
import { setInstalledPlugins } from '../../shared/plugins/index.ts'
import { PluginManifest } from '../../shared/plugins/types.ts'
import type { ExternalMcpClient } from './external.ts'

// 各 CLI 的全局配置都按 HOME 找、挂载的账在数据目录里：都指到临时目录再加载被测模块，不碰本机
const home = mkdtempSync(path.join(tmpdir(), 'ext-mcp-'))
process.on('exit', () => rmSync(home, { recursive: true, force: true }))
process.env.HOME = home
process.env.USERPROFILE = home
process.env.AGENT_PANEL_DATA = path.join(home, 'data')
for (const k of ['CLAUDE_CONFIG_DIR', 'CODEX_HOME', 'PI_CODING_AGENT_DIR']) delete process.env[k]
const { externalMcpApi, externalServer, oldExternalNames, registerExternalMcp, releaseExternal, takeOldExternal } =
  await import('./external.ts')

const server = (key: string): McpServer => ({
  name: 'x',
  transport: 'stdio',
  command: '/usr/bin/node',
  args: ['/data/host.mjs'],
  env: { KEY: key },
  url: '',
  headers: {},
})

/** 凭据存在插件自己那里：传同一份进来就是「插件关了又打开」 */
function fakeProvider(clients = new Map<string, ExternalMcpClient>()) {
  let n = clients.size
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

/** 清单里写了「能挂到面板外」的插件 */
function registerPlugin() {
  const mount = { tools: [{ id: 'img', label: '出图', category: 'media', via: 'external' }] }
  setInstalledPlugins([PluginManifest.parse({ id: 'fake', name: '假的', version: '1.0.0', mount }) as never])
  return () => setInstalledPlugins([])
}

const src = '/' + encodeURIComponent('plugin:fake')
const app = externalMcpApi()
const post = (url: string, body: unknown = {}) =>
  app.request(url, { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json' } })
const view = async (r: Response | Promise<Response>) => (await (await r).json()) as ExternalMcpView

test('一键接入写进 CLI 全局配置、认得出是哪个接入方；撤销只删带这个凭据的条目', async () => {
  const off = fakeProvider()
  try {
    let v = await view(post(`${src}/install`, { cli: 'commandcode' }))
    const cc = v.clis.find((c) => c.id === 'commandcode')!
    assert.equal(cc.state, 'ours')
    const file = path.join(home, '.commandcode/mcp.json')
    assert.equal(JSON.parse(readFileSync(file, 'utf8')).mcpServers.fakeimg.env.KEY, cc.client)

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
    assert.equal(v.clis.find((c) => c.id === 'commandcode')?.state, 'other')
    v = await view(post(`${src}/clients/${cc.client}/revoke`))
    assert.equal(v.clients.length, 1)
    assert.equal(JSON.parse(readFileSync(file, 'utf8')).mcpServers.fakeimg.env.KEY, 'mine')

    // 没登记的来源回明确的错误
    const r = await app.request('/' + encodeURIComponent('plugin:none'))
    assert.equal(r.status, 400)
  } finally {
    off()
  }
})

test('能挂载的 CLI 不给一键接入：在挂载页勾，两边都写会出现两套同样的工具', async () => {
  const off = fakeProvider()
  try {
    const v = await view(app.request(src))
    assert.deepEqual(
      v.clis.filter((c) => c.mountable).map((c) => c.id),
      CLIS.filter((d) => d.mount).map((d) => d.id),
    )
    const r = await post(`${src}/install`, { cli: 'claude' })
    assert.equal(r.status, 400)
    assert.match(((await r.json()) as { error: string }).error, /挂载到 Agent|Mount to agents/)
    assert.equal((await view(app.request(src))).clients.length, 0, '没装成就不留下凭据')
  } finally {
    off()
  }
})

test('挂载取条目：第一次发凭据，之后一直用同一个；被撤销了才发新的；取消挂载就作废', () => {
  const clients = new Map<string, ExternalMcpClient>()
  const off = fakeProvider(clients)
  const first = externalServer('plugin:fake', { name: 'Claude Code · 本机' })!
  assert.equal(first.server.name, 'fakeimg')
  assert.equal(first.server.env.KEY, first.client)
  assert.deepEqual([...clients.values()], [{ id: first.client, name: 'Claude Code · 本机', clis: [] }])

  // 每次更新挂载目录都会来取一遍：换凭据的话 ChatGPT 对话、任务和保存目录就找不回来了
  const again = externalServer('plugin:fake', { name: 'Claude Code · 本机', client: first.client })!
  assert.equal(again.client, first.client)
  assert.equal(clients.size, 1)

  releaseExternal('plugin:fake', first.client)
  assert.equal(clients.size, 0)
  const next = externalServer('plugin:fake', { name: 'Claude Code · 本机', client: first.client })!
  assert.equal(clients.has(next.client), true)

  // 插件关着的时候取消挂载：凭据在插件自己那里，等它再打开时补着作废
  off()
  assert.equal(externalServer('plugin:fake', { name: 'x', client: next.client }), undefined)
  releaseExternal('plugin:fake', next.client)
  assert.equal(clients.size, 1)
  fakeProvider(clients)()
  assert.equal(clients.size, 0)
})

test('挂载接手以前一键写进配置的那一条：先拿掉、写成了作废旧凭据、没写成放回；手动粘贴的不动', async () => {
  const clients = new Map<string, ExternalMcpClient>([
    ['old', { id: 'old', name: 'Codex · 本机', clis: ['codex', 'pi'] }],
    ['pasted', { id: 'pasted', name: '手动装的', clis: [] }],
  ])
  const off = fakeProvider(clients)
  const file = path.join(home, '.codex/config.toml')
  mkdirSync(path.dirname(file), { recursive: true })
  // 启动命令是写的时候那个 node 的路径：升级以后和现在的不一样，照样认得
  const entry = (key: string) =>
    `[mcp_servers.fakeimg]\ncommand = "/old/node"\nargs = ["/data/host.mjs"]\n\n[mcp_servers.fakeimg.env]\nKEY = "${key}"\n`
  const mine = '# 我的\nmodel = "gpt-5"\n\n[mcp_servers.docs]\ncommand = "npx"\n\n'
  const text = () => readFileSync(file, 'utf8')
  try {
    writeFileSync(file, mine + entry('old'))
    assert.deepEqual(await oldExternalNames('codex'), ['fakeimg'])
    // 这次挂载不带它：不碰
    assert.deepEqual((await takeOldExternal('codex', [])).names, [])
    assert.match(text(), /fakeimg/)

    const failed = await takeOldExternal('codex', ['fakeimg'])
    assert.doesNotMatch(text(), /fakeimg/)
    assert.match(text(), /^# 我的\nmodel = "gpt-5"[\s\S]*\[mcp_servers\.docs\]/)
    await failed.restore()
    assert.match(text(), /KEY = "old"/)
    assert.equal(clients.has('old'), true)

    const ok = await takeOldExternal('codex', ['fakeimg'])
    ok.done()
    assert.doesNotMatch(text(), /fakeimg/)
    // 同一个凭据还装在 Pi 里：那边照用
    assert.deepEqual(clients.get('old')?.clis, ['pi'])

    // 不是面板写的（用户照着「手动安装」粘的）：是他自己的配置
    writeFileSync(file, mine + entry('pasted'))
    assert.deepEqual(await oldExternalNames('codex'), [])
    assert.deepEqual((await takeOldExternal('codex', ['fakeimg'])).names, [])
    assert.match(text(), /KEY = "pasted"/)
  } finally {
    off()
  }
})

test('挂载时发的凭据在接入方列表里标明挂在哪，不能在这里撤', async () => {
  const clients = new Map<string, ExternalMcpClient>()
  const off = fakeProvider(clients)
  const undo = registerPlugin()
  try {
    const { client } = externalServer('plugin:fake', { name: 'Codex · 本机' })!
    mkdirSync(path.join(home, 'data/config'), { recursive: true })
    const mount = { via: 'native', at: '', writes: [], clients: { 'tool:fake.img': client } }
    writeFileSync(
      path.join(home, 'data/config/agent-mounts.json'),
      JSON.stringify({ version: 2, agents: { codex: mount } }),
    )
    const v = await view(app.request(src))
    assert.equal(v.item, 'tool:fake.img')
    assert.equal(v.clients[0].mount, 'codex')
    assert.equal(v.clis.find((c) => c.id === 'codex')?.mounted, true)
    assert.equal(v.clis.find((c) => c.id === 'claude')?.mounted, undefined)
    const r = await post(`${src}/clients/${client}/revoke`)
    assert.equal(r.status, 400)
    assert.equal(clients.has(client), true)
  } finally {
    undo()
    off()
  }
})
