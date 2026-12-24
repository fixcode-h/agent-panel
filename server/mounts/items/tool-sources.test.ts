/**
 * 挂载页的两个 MCP 来源：插件的工具组（GPT 生图要发凭据）和用户自己的 MCP 服务。
 * 数据目录和用户目录都换成临时的：store.ts 在模块顶层就算数据目录，要在 import 之前设好
 */
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { t } from '../../../shared/i18n.ts'
import { McpServer } from '../../../shared/library.ts'
import { PLUGIN_ENTRY_ENV } from '../../../shared/mcp-library/plugin-entry.ts'
import type { MountsState } from '../../../shared/mounts/schema.ts'
import { setEnabledPlugins, setInstalledPlugins } from '../../../shared/plugins/index.ts'
import { PluginManifest } from '../../../shared/plugins/types.ts'
import type { ExternalMcpClient } from '../../mcp-library/external.ts'

const home = mkdtempSync(path.join(tmpdir(), 'mount-tools-'))
process.on('exit', () => rmSync(home, { recursive: true, force: true }))
process.env.AGENT_PANEL_DATA = path.join(home, 'data')
process.env.HOME = home
process.env.USERPROFILE = home
for (const k of ['CLAUDE_CONFIG_DIR', 'CODEX_HOME', 'PI_CODING_AGENT_DIR']) delete process.env[k]
mkdirSync(path.join(home, 'data/config'), { recursive: true })

const { registerExternalMcp } = await import('../../mcp-library/external.ts')
const { saveProjectMcp } = await import('../../mcp-library/file.ts')
const { mcpOutsideRows } = await import('../../../shared/mcp-library/outside.ts')
const { mountEntries } = await import('./index.ts')
const { mountAgent, mountsState, refreshMounts, setPicks, unmountAgent } = await import('../index.ts')
const { picksOf, loadPicks, savePicks } = await import('../picks.ts')

const byId = async (id: string) => (await mountEntries()).find((e) => e.item.id === id)

const tools = [
  { id: 'img', label: '出图', category: 'media', via: 'external', recommend: true, unlessNative: 'image' },
  { id: 'edit', label: '改文件', category: 'common', via: 'entry', tools: ['a_read', 'a_write'] },
]
/** 装着、开着一个能挂到面板外的假插件 */
function withPlugin() {
  setInstalledPlugins([PluginManifest.parse({ id: 'fake', name: '假的', version: '1.0.0', mount: { tools } }) as never])
  setEnabledPlugins({ fake: { enabled: true } } as never)
}
/** 插件跑起来了，登记它的入口；凭据存在插件自己那里 */
const register = (clients: Map<string, ExternalMcpClient>) =>
  registerExternalMcp({
    source: 'plugin:fake',
    name: 'fakeimg',
    clients: () => [...clients.values()],
    issue: (name, clis) => {
      const c = { id: randomUUID(), name, clis }
      clients.set(c.id, c)
      return c
    },
    server: (id) =>
      clients.has(id)
        ? McpServer.parse({
            name: 'x',
            transport: 'stdio',
            command: 'node',
            env: { KEY: id, [PLUGIN_ENTRY_ENV]: 'fake' },
          })
        : undefined,
    setClis: (id, clis) => void (clients.get(id)!.clis = clis),
    revoke: (id) => {
      const c = clients.get(id)
      clients.delete(id)
      return c
    },
  })

test('插件的工具组：自带主机的登记上了才能挂，条目带同一个凭据；要经面板的没跑起来也不灰', async () => {
  assert.equal(await byId('tool:fake.img'), undefined, '插件没开不列')
  withPlugin()
  const entry = (await byId('tool:fake.edit'))!
  // 不单独写一条，合用 panel-tools；跑起来以后按它声明的算（server/external/catalog.test.ts）
  assert.deepEqual(
    [entry.item.blocked, entry.item.needsPanel, entry.viaPanel, entry.server],
    [undefined, true, true, undefined],
  )
  assert.equal((await byId('tool:fake.img'))!.item.blocked, 'plugin-old')

  const clients = new Map<string, ExternalMcpClient>()
  const off = register(clients)
  try {
    const img = (await byId('tool:fake.img'))!
    assert.deepEqual([img.item.blocked, img.item.needsPanel, img.serverName], [undefined, undefined, 'fakeimg'])
    const a = { cli: 'claude', cliName: 'Claude Code' }
    const first = (await img.server!(a))!
    assert.deepEqual([first.server.name, first.server.env.KEY], ['fakeimg', first.client])
    assert.equal(clients.get(first.client!)?.name, t('{cli} · 本机', { cli: 'Claude Code' }))
    assert.equal((await img.server!({ ...a, client: first.client }))!.client, first.client)
    // 页面只是看一眼：凭据已经没了也不发新的，不然每开一次挂载页就多一个没人认领的
    assert.equal(await img.server!({ ...a, client: 'gone', peek: true }), undefined)
    assert.equal(clients.size, 1)
    await img.release!(first.client!)
    assert.equal(clients.size, 0)
  } finally {
    off()
    setInstalledPlugins([])
  }
})

test('挂到 Codex：换掉以前一键接入的那条、凭据一直是同一个，插件重开也不换；取消勾选撤掉条目并作废', async () => {
  withPlugin()
  const clients = new Map<string, ExternalMcpClient>([['old', { id: 'old', name: 'Codex · 本机', clis: ['codex'] }]])
  let off = register(clients)
  const file = path.join(home, '.codex/config.toml')
  mkdirSync(path.dirname(file), { recursive: true })
  const mine = '# 我的\nmodel = "gpt-5"\n'
  const env = `KEY = "old"\n${PLUGIN_ENTRY_ENV} = "fake"\n`
  writeFileSync(file, `${mine}\n[mcp_servers.fakeimg]\ncommand = "node"\n\n[mcp_servers.fakeimg.env]\n${env}`)
  const key = () => /KEY = "([^"]+)"/.exec(readFileSync(file, 'utf8'))?.[1]
  try {
    // Codex 自己会出图，默认不勾，用户点了才有
    await mountAgent('codex', { picks: { 'tool:fake.img': true } })
    const id = key()!
    assert.notEqual(id, 'old')
    assert.deepEqual([...clients.keys()], [id], '旧凭据作废，只剩新发的')
    assert.equal(readFileSync(file, 'utf8').match(/\[mcp_servers\.fakeimg\]/g)?.length, 1)

    // 面板重启：插件比挂载晚登记，中间那次重新生成不能把条目撤了、也不能换凭据
    off()
    await refreshMounts()
    assert.equal(key(), id)
    // 用户这时点了「重新写」：也不能换
    await mountAgent('codex', { force: true })
    off = register(clients)
    await refreshMounts()
    assert.equal(key(), id)
    assert.deepEqual([...clients.keys()], [id])

    await setPicks('codex', { set: { 'tool:fake.img': false } })
    assert.equal(key(), undefined)
    assert.equal(clients.size, 0)

    // 关了插件以后才卸下：凭据等它再打开时作废
    await setPicks('codex', { set: { 'tool:fake.img': true } })
    setEnabledPlugins({ fake: { enabled: false } } as never)
    off()
    await refreshMounts()
    await unmountAgent('codex')
    assert.equal(clients.size, 1)
    off = register(clients)
    assert.equal(clients.size, 0)
    assert.match(readFileSync(file, 'utf8'), /^# 我的\nmodel = "gpt-5"\n/)
  } finally {
    off()
    setInstalledPlugins([])
  }
})

test('用户自己的 MCP：只列全局的、默认不勾、说明里没有令牌；删掉以后勾选也忘掉', async () => {
  const url = `https://mcp.example/mcp?api_key=${'for-test-value-9f31'}`
  const sv = (name: string) => McpServer.parse({ name, transport: 'http', url })
  const outside = McpServer.parse({
    name: 'gptimage',
    transport: 'stdio',
    command: 'node',
    env: { [PLUGIN_ENTRY_ENV]: 'gpt-image' },
  })
  const lib = {
    docs: { server: sv('docs'), clis: [], activation: 'global' as const },
    game: { server: sv('game'), clis: [], activation: 'project' as const },
    gptimage: { server: outside, clis: [], activation: 'global' as const },
  }
  await saveProjectMcp(lib)
  const mine = (await mountEntries()).filter((e) => e.item.kind === 'mcp')
  assert.deepEqual(
    mine.map((e) => [e.item.id, e.item.recommend, e.serverName]),
    [['mcp:docs', false, 'docs']],
  )
  assert.doesNotMatch(mine[0].item.desc, /for-test/)
  // 写进配置的是原文
  assert.equal((await mine[0].server!({ cli: 'codex', cliName: 'Codex' }))!.server.url, url)

  // MCP 页「外面也用」：读的是挂载页同一份状态
  const items = mine.map((e) => e.item)
  const agent = { name: 'Codex', native: true, checked: ['mcp:docs'], status: 'unmounted', blocked: {} }
  const state = {
    items,
    agents: [
      { ...agent, cli: 'codex' },
      { cli: 'pi', native: false },
    ],
  } as unknown as MountsState
  assert.deepEqual(mcpOutsideRows(state, 'docs'), [{ cli: 'codex', name: 'Codex', on: true, mounted: false }])
  assert.deepEqual(mcpOutsideRows(state, 'game'), [])

  await savePicks('codex', { on: ['mcp:docs', 'mcp:game', 'skill:grilling'], off: [], seen: ['mcp:docs'] })
  // 页面上「会写哪几处」列得出它，地址里的令牌遮掉
  const { writes } = (await mountsState()).agents.find((a) => a.cli === 'codex')!
  const shown = writes.find((w) => w.kind === 'toml-table')!.text
  assert.match(shown, /mcp\.example\/mcp/)
  assert.doesNotMatch(shown, /for-test/)
  await saveProjectMcp({ game: lib.game })
  // 勾选在存库之后的后台去掉：等到它做完
  for (let i = 0; i < 100 && picksOf(await loadPicks(), 'codex').seen.length; i++)
    await new Promise((r) => setTimeout(r, 10))
  await refreshMounts()
  assert.deepEqual(picksOf(await loadPicks(), 'codex'), { on: ['mcp:game', 'skill:grilling'], off: [], seen: [] })
  assert.doesNotMatch(readFileSync(path.join(home, 'data/config/mount-picks.json'), 'utf8'), /mcp:docs/)
})
