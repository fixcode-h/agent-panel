/**
 * 面板外的会话看得到哪些工具（ADR 0114）：起一个假插件，看没勾的、设成不许的、要面板页面的、名字太长的都不列，
 * 动作变成工具时参数里不带 projectId；面板自己的几个在外面照样能用。
 * 运行：node scripts/unit-tests.mjs --files=server/external/catalog.test.ts
 */
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { after, test } from 'node:test'
import { pathToFileURL } from 'node:url'
import type { Project } from '../../shared/schema.ts'
import type { McpCallContext, PluginConfirm } from '../plugins/sdk.ts'
import type { Installed } from '../plugins/store.ts'
import type { ExtTool } from './sources/source.ts'

const home = realpathSync(mkdtempSync(path.join(tmpdir(), 'ap-catalog-')))
process.on('exit', () => rmSync(home, { recursive: true, force: true }))
process.env.AGENT_PANEL_DATA = path.join(home, 'data')
process.env.HOME = home
process.env.USERPROFILE = home
for (const k of ['CLAUDE_CONFIG_DIR', 'CODEX_HOME']) delete process.env[k]

const { setActionHost } = await import('../app-actions/index.ts')
const { setEnabledPlugins, setInstalledPlugins } = await import('../../shared/plugins/index.ts')
const { PluginManifest } = await import('../../shared/plugins/types.ts')
const { saveTool, setToolOff } = await import('../custom-tools/store.ts')
const { readKnowledgeState } = await import('../knowledge/store.ts')
const { mountEntries } = await import('../mounts/items/index.ts')
const { writeLedger } = await import('../mounts/ledger.ts')
const { stopPlugin, syncRuntime } = await import('../plugins/runtime.ts')
const { initProjectData } = await import('../project-data/index.ts')
const { toolsFor } = await import('./catalog.ts')
const { setExternalDeps } = await import('./deps.ts')
const { setLevel } = await import('./perms.ts')

const zod = pathToFileURL(createRequire(import.meta.url).resolve('zod')).href
const LONG = `fk_${'x'.repeat(30)}`
const PLUGIN = `
import { z } from ${JSON.stringify(zod)}
const tool = (name, external) => ({
  name, description: name, inputSchema: { type: 'object', properties: {} }, external,
  call: async (args) => ({ content: [{ type: 'text', text: name + JSON.stringify(args) }] }),
})
const tools = [
  tool('fk_read', { perm: 'read', needs: ['project'] }), tool('fk_off', { perm: 'off' }),
  tool('fk_page', { perm: 'read', needs: ['page'] }), tool('fk_plain'), tool('fk_other', { perm: 'read' }),
  tool('fk_loose', { perm: 'read' }), tool('${LONG}', { perm: 'read' }), tool('custom_tool', { perm: 'read' }),
]
const servers = [{ name: 'fk', tools: () => tools }]
export default () => ({
  catalog: () => ({ servers }),
  tools: (run) => {
    // 有自己项目表的插件（UE 那样）：面板没认出来时自己认
    if (process.env.FAKE_OWN_PROJECTS) run.pickRoot([{ id: 'own', name: 'own', root: run.cwd }])
    return { servers, hint: '假插件的用法，谁在用：' + run.origin.cliName }
  },
  actions: [{
    name: 'fake.list', title: '列出', description: '先 fake.list 再说', level: 'read', useWhen: '看 fake.list 有什么',
    input: z.object({ projectId: z.string().optional(), q: z.string().optional().describe('fake.list 里的名字') }),
    external: { perm: 'read', needs: ['project'] },
    run: async (args) => args,
  }],
})`
mkdirSync(path.join(home, 'fake'), { recursive: true })
writeFileSync(path.join(home, 'fake/server.mjs'), PLUGIN)
const group = { category: 'common', via: 'entry' }
const manifest = PluginManifest.parse({
  id: 'fake',
  name: '假的',
  version: '1.0.0',
  server: 'server.mjs',
  mount: {
    tools: [
      {
        ...group,
        id: 'main',
        label: '常用',
        recommend: true,
        tools: ['fk_read', 'fk_off', 'fk_page', 'fk_plain', LONG, 'custom_tool', 'fake.list'],
      },
      { ...group, id: 'other', label: '没勾的', tools: ['fk_other'] },
      { ...group, id: 'soon', label: '还没放开的', recommend: true, tools: ['fk_plain'] },
    ],
    perms: [
      { id: 'read', label: '看', default: 'allow', groups: ['main', 'other'] },
      { id: 'off', label: '删', default: 'ask', groups: ['main'] },
    ],
  },
})
const one = { manifest, dir: path.join(home, 'fake'), installedAt: '1' } as unknown as Installed
setActionHost({ api: async () => undefined, ui: () => 0 } as never)
setInstalledPlugins([manifest as never])
setEnabledPlugins({ fake: { enabled: true, config: {} } } as never)
after(() => stopPlugin('fake'))

const projects = ['game', 'web'].map((id) => ({ id, name: id, path: path.join(home, 'work', id) }) as Project)
for (const p of projects) mkdirSync(path.join(p.path, 'src'), { recursive: true })
setExternalDeps({ projects: async () => projects, agents: async () => [], version: '0' })
initProjectData({ getProject: async (id) => projects.find((p) => p.id === id), docRoot: async () => undefined })
await writeLedger({
  version: 2,
  agents: { claude: { via: 'native', at: '', writes: [], created: [], clients: {} } },
})

const [game, web] = projects
writeFileSync(path.join(web.path, '.p4config'), '')
const session = (cwd: string, id = 'ext-claude-1') => ({ id, cli: 'claude', cliName: 'Claude Code', cwd, at: 0 })
const inGame = { session: session(path.join(game.path, 'src')), project: game }
const names = (list: ExtTool[]) => list.map((x) => x.name).sort()
const blockedOf = async (id: string) => (await mountEntries()).find((e) => e.item.id === id)?.item.blocked

async function call(name: string, args: Record<string, unknown>, ctx: Partial<McpCallContext> = {}) {
  const { tools } = await toolsFor({ ...inGame, only: name })
  const r = await tools[0].tool.call(args, { taskId: inGame.session.id, callId: '1', ...ctx })
  const [c] = r.content
  return { text: c.type === 'text' ? c.text : '', bad: !!r.isError }
}

test('插件没跑起来时条目不灰掉；跑起来后按它声明的列：没勾、不许、要页面、太长、重名的都不列', async () => {
  assert.equal(await blockedOf('tool:fake.main'), undefined, '标了的话，面板每次启动都要把挂着的撤掉又写回去')
  await syncRuntime(
    [one],
    () => true,
    () => ({}),
  )
  assert.equal(await blockedOf('tool:fake.soon'), 'later')
  const before = await toolsFor(inGame)
  const mine = ['custom_tool', 'knowledge_lookup', 'knowledge_record', 'panel_job']
  assert.deepEqual(names(before.tools), [...mine, 'fake_list', 'fk_off', 'fk_read'].sort())
  assert.equal(before.tools.find((x) => x.name === 'custom_tool')?.pluginId, 'panel', '重名的算面板自己的')
  assert.match(before.instructions.slice(0, 200), /打开 Agent 面板[\s\S]*panel_job/)
  assert.match(before.instructions, /谁在用：Claude Code/)
  await setLevel('fake.off', 'deny')
  const now = await toolsFor(inGame)
  assert.deepEqual(names(now.tools), [...mine, 'fake_list', 'fk_read'].sort())
  const edit = (await mountEntries()).find((e) => e.item.id === 'tool:fake.main')!
  assert.deepEqual(edit.item.tools, ['fk_read', LONG, 'custom_tool', 'fake_list'])
})

test('不在项目里的不列要项目的；对得上几个项目的照样列，调用时说能选哪几个', async () => {
  const nowhere = async (id: string) => names((await toolsFor({ session: session(home, id) })).tools)
  assert.deepEqual(await nowhere('ext-claude-2'), ['custom_tool', 'panel_job'])
  // 插件用自己的项目表认过了：听它的，UE 能认出面板里没有的项目
  process.env.FAKE_OWN_PROJECTS = '1'
  assert.deepEqual(await nowhere('ext-claude-4'), ['custom_tool', 'fk_read', 'panel_job'])
  delete process.env.FAKE_OWN_PROJECTS
  const many = await toolsFor({ session: session(path.join(home, 'work'), 'ext-claude-3') })
  assert.ok(names(many.tools).includes('fake_list'))
  assert.match(many.blocked.knowledge_lookup, /2 个面板项目：game、web[\s\S]*project=/)
  assert.match(many.blocked.fake_list, /project=/)
  assert.match(many.blocked.fk_read, /project=/)
})

test('插件动作：参数里没有 projectId，外面硬传也还是认出来的那个项目；说明里的动作名换成工具名', async () => {
  const { tools } = await toolsFor({ ...inGame, only: 'fake_list' })
  const { description, inputSchema, guide } = tools[0].tool
  assert.deepEqual(Object.keys(inputSchema.properties as object), ['q', 'project'])
  assert.doesNotMatch(JSON.stringify([description, inputSchema, guide]), /fake\.list/)
  assert.deepEqual(JSON.parse((await call('fake_list', { projectId: 'web', project: 'game', q: 'a' })).text), {
    projectId: 'game',
    q: 'a',
  })
})

test('自建工具：停用的跑不了，设了运行前先问的每次都问、问的是真要跑的命令；新建修改不给', async () => {
  const draft = { id: 'say-hi', name: '打招呼', run: { command: 'echo hi' }, effect: 'read' }
  await saveTool({ scope: 'global', draft, replace: false })
  assert.match((await call('custom_tool', { action: 'list' })).text, /say-hi/)
  assert.match((await call('custom_tool', { action: 'run', id: 'say-hi' })).text, /hi/)
  await setToolOff('say-hi', true)
  assert.match((await call('custom_tool', { action: 'run', id: 'say-hi' })).text, /停用了/)
  assert.match((await call('custom_tool', { action: 'save', draft })).text, /到面板里做/)

  await saveTool({ scope: 'global', draft: { ...draft, id: 'ask-me', confirm: true }, replace: false })
  const asked: PluginConfirm[] = []
  const no = async (req: PluginConfirm) => (asked.push(req), { allow: false, message: '用户没有同意' })
  const r = await call('custom_tool', { action: 'run', id: 'ask-me' }, { confirm: no })
  assert.deepEqual([r.bad, r.text], [true, '用户没有同意'])
  assert.deepEqual([asked[0].perm, asked[0].must], ['tools', true])
  assert.match(asked[0].detail!, /echo hi/)
  assert.ok((await call('custom_tool', { action: 'run', id: 'ask-me' })).bad, '问不了就不跑')
})

test('记教训：先进待确认，这个会话里马上查得到、别的会话查不到；不能改写用户收下的', async () => {
  const lesson = {
    kind: 'lesson',
    title: '改完表先跑一次导出',
    rule: '改完 `a.xlsx` 跑 `npm run export`',
    paths: ['src/a.ts'],
  }
  const r = await call('knowledge_record', { ...lesson, cause: '漏了导出，游戏里还是旧数值' })
  assert.match(r.text, /待确认：改完表先跑一次导出/)
  const { candidates } = await readKnowledgeState('game')
  assert.deepEqual(
    candidates.map((c) => c.convs),
    [['ext-claude-1']],
  )
  // 会话开在子目录里、给的是绝对路径，都认得出是哪个文件
  writeFileSync(path.join(game.path, 'src/a.ts'), '')
  for (const f of ['a.ts', path.join(game.path, 'src/a.ts')])
    assert.match((await call('knowledge_lookup', { files: [f] })).text, /改完表先跑一次导出/)
  const other = await call('knowledge_lookup', { files: ['src/a.ts'] }, { taskId: 'ext-claude-9' })
  assert.doesNotMatch(other.text, /改完表先跑一次导出/)
  const change = await call('knowledge_record', { ...lesson, id: 'L-1', change: '要改', cause: '同上' })
  assert.deepEqual([change.bad, /到面板里做/.test(change.text)], [true, true])
})

test('P4 归类只在 P4 项目里列；没写清楚分哪些就不动，不能把别人打开的一起分了', async () => {
  const inWeb = { session: session(web.path, 'ext-claude-4'), project: web }
  const p4 = (await toolsFor(inWeb)).tools.find((x) => x.name === 'p4_split_changelists')!
  for (const args of [{}, { files: [] }, { from: 'default' }]) {
    const r = await p4.tool.call({ descriptions: {}, ...args }, { taskId: inWeb.session.id, callId: '1' })
    assert.equal(r.isError, true)
    assert.match(JSON.stringify(r.content), /没有动：外面不知道哪些是你改的/)
  }
})
