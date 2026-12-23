/**
 * 装着但没加载起来的插件怎么恢复（架构调整 A7）：和面板不兼容的旧插件经「检查更新 → 升级」走正常安装流程恢复，
 * 数据和参数都在；原因分清是插件旧还是面板旧；删除时照正常插件清副本、不误删面板内置的。GitHub 用假的回复。
 */
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { Hono } from 'hono'
import type { BrokenPlugin } from '../../shared/plugins/broken.ts'
import type { InstallPreview, PluginRow } from '../../shared/api-contract/plugins.ts'
import type { PluginUpdate } from '../../shared/plugins/version.ts'
import { makeZip } from './zip-test-kit.ts'

const dataDir = mkdtempSync(path.join(tmpdir(), 'agent-panel-plugin-broken-'))
process.env.AGENT_PANEL_DATA = dataDir
// 断言用的是中文提示：服务端启动时按设置定语言（server/lang.ts），不写就跟系统走（CI 上是英文）
writeFileSync(path.join(dataDir, 'settings.json'), JSON.stringify({ language: 'zh' }))
// 有代理时请求走代理、不经过 fetch，下面假的 GitHub 就接不住，会真去联网
for (const k of ['HTTPS_PROXY', 'https_proxy', 'HTTP_PROXY', 'http_proxy']) delete process.env[k]

const { pluginsContract } = await import('../../shared/api-contract/plugins.ts')
const { contractProblems } = await import('../../shared/api-contract/define.ts')
const { getSettings, saveSettings } = await import('../settings.ts')
const { pluginsApi } = await import('./api.ts')
const { initPlugins, reloadPlugins } = await import('./manager.ts')
const { DEFAULT_MARKET } = await import('./github.ts')

// ---- 假的 GitHub：插件目录和 Release 附件 ----
/** 市场里有哪些插件，以及每个插件包的清单 */
const market: Record<string, Record<string, unknown>> = {}
const realFetch = globalThis.fetch
globalThis.fetch = (async (input: string | URL | Request) => {
  const url = String(input instanceof Request ? input.url : input)
  if (url.endsWith('/plugins.json')) {
    const plugins = Object.values(market).map((m) => ({
      id: m.id,
      name: m.name,
      version: m.version,
      tag: `${m.id}-v${m.version}`,
      asset: `${m.id}.zip`,
    }))
    return Response.json({ plugins })
  }
  const asset = /\/([a-z-]+)\.zip$/.exec(url)?.[1]
  if (asset && market[asset]) return new Response(makeZip({ 'plugin.json': JSON.stringify(market[asset]) }))
  return new Response('', { status: 404 })
}) as typeof fetch

const app = new Hono().route('/api/plugins', pluginsApi())
const call = async <T>(method: string, url: string, body?: unknown): Promise<T> => {
  const res = await app.request(`/api/plugins${url}`, {
    method,
    ...(body !== undefined && { body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } }),
  })
  const json = (await res.json()) as T & { error?: string }
  assert.ok(res.ok, `${method} ${url} → ${res.status} ${json.error}`)
  return json
}
const list = () => call<{ plugins: PluginRow[]; broken: BrokenPlugin[] }>('GET', '')

const dir = (...p: string[]) => path.join(dataDir, ...p)
const github = { kind: 'github', ref: DEFAULT_MARKET, tag: 'x' }
/** 往数据目录放一个插件包，连同它自己的数据 */
function put(manifest: Record<string, unknown>, source: unknown = github) {
  const id = String(manifest.id)
  mkdirSync(dir('plugins', id), { recursive: true })
  mkdirSync(dir('plugin-data', id), { recursive: true })
  writeFileSync(dir('plugins', id, 'plugin.json'), JSON.stringify(manifest))
  if (source) writeFileSync(dir('plugins', id, '.install.json'), JSON.stringify({ source, installedAt: 'x' }))
  writeFileSync(dir('plugin-data', id, 'work.json'), '{"做了":"很久"}')
}
const hasData = (id: string) =>
  existsSync(dir('plugin-data', id, 'work.json')) &&
  readFileSync(dir('plugin-data', id, 'work.json'), 'utf8').includes('很久')

/** 角色、工作流的假数据：demo 插件带进来的一个角色，和面板内置的「开发」 */
let agents: { id: string; name: string; origin: string; includes: string[] }[] = []
await initPlugins({
  state: async () => ({ agents: agents as never, workflows: [], categories: [], tags: [] }),
  projects: async () => [],
  categories: async () => [],
  ops: {} as never,
  deleteAgent: async (id) => void (agents = agents.filter((a) => a.id !== id)),
  deleteWorkflow: async () => undefined,
  setCapabilities: async () => undefined,
  docRoot: async (p) => p.path,
})

test.beforeEach(async () => {
  for (const d of ['plugins', 'plugin-data', 'plugin-market-cache.json'])
    rmSync(dir(d), { recursive: true, force: true })
  for (const k of Object.keys(market)) delete market[k]
  agents = []
  await saveSettings({ ...(await getSettings()), plugins: {} })
})
test.after(() => {
  globalThis.fetch = realFetch
  rmSync(dataDir, { recursive: true, force: true })
})

/** 用到面板已经去掉的模块（12 月去掉语音输入时删的）的旧版插件 */
const old = (id = 'demo', more = {}) => ({
  id,
  name: '示例设计',
  version: '1.0.0',
  api: 4,
  icon: 'palette',
  settings: [{ key: 'size', type: 'number', label: '大小', default: 1 }],
  hostModules: { web: ['shared/moss'] },
  ...more,
})

test('旧插件用到面板去掉的模块：说明是插件旧、查得到新版，升级后恢复，数据和参数都在，不让退回那个旧版', async () => {
  put(old())
  await saveSettings({ ...(await getSettings()), plugins: { demo: { enabled: true, config: { size: 7 } } } })
  await reloadPlugins()

  const before = await list()
  assert.deepEqual(contractProblems(pluginsContract.list.res, before), [])
  assert.equal(before.plugins.length, 0)
  const b = before.broken[0]
  assert.deepEqual(
    { id: b.id, name: b.name, version: b.version, fix: b.fix, source: b.source },
    { id: 'demo', name: '示例设计', version: '1.0.0', fix: 'plugin', source: github },
  )
  assert.match(b.error, /web:shared\/moss.*升级插件/)
  assert.ok(!('manifest' in b), '清单不带给网页')

  // 市场里出了能用的新版：检查更新查得到它
  market.demo = old('demo', { version: '1.1.0', hostModules: { web: ['shared/task'] } })
  const { updates, errors } = await call<{ updates: PluginUpdate[]; errors: unknown[] }>('GET', '/updates?refresh=1')
  assert.deepEqual(errors, [])
  assert.deepEqual(updates, [
    { id: 'demo', current: '1.0.0', latest: '1.1.0', install: { repo: DEFAULT_MARKET, id: 'demo' } },
  ])

  // 预览说的是「更新」，不是新装
  const preview = await call<InstallPreview>('POST', '/install/github', updates[0].install)
  assert.equal(preview.installed?.version, '1.0.0')
  await call('POST', '/install/confirm', { token: preview.token })

  const after = await list()
  assert.equal(after.broken.length, 0)
  const row = after.plugins[0]
  assert.equal(row.manifest.version, '1.1.0')
  assert.equal(row.enabled, true)
  assert.deepEqual(row.config, { size: 7 })
  assert.equal(row.rollback, '', '换掉的旧版这个面板加载不了，不能给「退回上一版」')
  assert.ok(hasData('demo'))
})

test('要更高插件接口的：说升级面板；市场里有更新的版本也不算「有更新」，换了照样加载不了', async () => {
  put(old('demo', { api: 99, hostModules: undefined }))
  market.demo = old('demo', { version: '2.0.0', api: 99 })
  await reloadPlugins()
  const { broken } = await list()
  assert.equal(broken[0].fix, 'panel')
  assert.match(broken[0].error, /插件接口 99.*先升级面板/)
  assert.deepEqual((await call<{ updates: unknown[] }>('GET', '/updates?refresh=1')).updates, [])
})

test('依赖的插件自己没加载起来：两个都列出来，说清是先处理依赖，版本都带着', async () => {
  put(old('base'))
  put({ id: 'demo', name: '示例', version: '1.0.0', api: 10, requires: { base: '>=1.0.0' } })
  await reloadPlugins()
  const broken = new Map((await list()).broken.map((b) => [b.id, b]))
  assert.equal(broken.get('base')?.fix, 'plugin')
  assert.equal(broken.get('demo')?.fix, 'requires')
  assert.equal(broken.get('demo')?.version, '1.0.0')
  assert.match(broken.get('demo')!.error, /依赖插件 base 装着但没加载起来/)
})

test('清单读不出来的：市场里有就能换上一份好的；安装记录丢了的不当成链接的本机目录', async () => {
  put(old())
  writeFileSync(dir('plugins', 'demo', 'plugin.json'), '{ 坏的')
  market.demo = old('demo', { version: '1.1.0', hostModules: undefined })
  // 依赖没满足、又没有安装记录：不能给出「重新链接」，那会把插件目录链接到自己再删掉
  put({ id: 'lost', name: '示例', version: '1.0.0', api: 10, requires: { none: '>=1.0.0' } }, null)
  await reloadPlugins()
  const broken = new Map((await list()).broken.map((b) => [b.id, b]))
  assert.deepEqual([broken.get('demo')?.fix, broken.get('demo')?.version], ['package', ''])
  assert.match(broken.get('demo')!.error, /JSON 文件读不出来/)
  assert.equal(broken.get('lost')?.source, undefined)
  const { updates } = await call<{ updates: PluginUpdate[] }>('GET', '/updates?refresh=1')
  assert.deepEqual(
    updates.map((u) => [u.id, u.current, u.latest]),
    [['demo', '', '1.1.0']],
  )
})

test('把面板自己的插件目录当本机目录链接：拒绝，包还在', async () => {
  put({ id: 'lost', name: '示例', version: '1.0.0', api: 10 }, null)
  await reloadPlugins()
  const r = await app.request('/api/plugins/install/dir', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ dir: dir('plugins', 'lost') }),
  })
  assert.equal(r.status, 400)
  assert.match(((await r.json()) as { error: string }).error, /不能链接到自己/)
  assert.ok(existsSync(dir('plugins', 'lost', 'plugin.json')))
})

test('链接的本机目录：来源写明是哪个目录；目录挪走了说清楚；删除只去掉链接，目录里的文件不动', async () => {
  const linked = mkdtempSync(path.join(tmpdir(), 'agent-panel-plugin-linked-'))
  writeFileSync(path.join(linked, 'plugin.json'), JSON.stringify(old()))
  mkdirSync(dir('plugins'), { recursive: true })
  const link = (to: string) =>
    writeFileSync(
      dir('plugins', 'demo.link.json'),
      JSON.stringify({ dir: to, source: { kind: 'dir', ref: to }, installedAt: 'x' }),
    )
  link(linked)
  await reloadPlugins()
  let b = (await list()).broken[0]
  assert.deepEqual([b.fix, b.source], ['plugin', { kind: 'dir', ref: linked }])

  link(path.join(linked, 'gone'))
  await reloadPlugins()
  b = (await list()).broken[0]
  assert.match(b.error, /链接的本机目录 .*gone 里没有 plugin\.json/)
  assert.equal(b.fix, 'package')

  link(linked)
  await reloadPlugins()
  await call('DELETE', '/demo')
  assert.equal((await list()).broken.length, 0)
  assert.ok(existsSync(path.join(linked, 'plugin.json')))
  rmSync(linked, { recursive: true, force: true })
})

test('删除没加载起来的插件：确认框列得出要清的角色副本，删的时候一起清；和面板内置重名的不动', async () => {
  const agent = (key: string) => ({ key, category: '开发', agent: { name: key, instructions: 'x' } })
  put(old('demo', { agents: [agent('demo-artist'), agent('developer')] }))
  agents = [
    { id: 'a1', name: '示例画师', origin: 'builtin:demo-artist', includes: [] },
    { id: 'a2', name: '开发', origin: 'builtin:developer', includes: [] },
  ]
  await reloadPlugins()
  const removal = await call<{ agents: string[] }>('GET', '/demo/removal')
  assert.deepEqual(removal.agents, ['示例画师'])
  await call('DELETE', '/demo')
  assert.deepEqual(
    agents.map((a) => a.id),
    ['a2'],
  )
  assert.ok(!existsSync(dir('plugins', 'demo')) && !existsSync(dir('plugin-data', 'demo')))
})
