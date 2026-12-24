/**
 * 「挂载到 Agent」（ADR 0108、0113）：Agent 的配置里只写指向，内容都在面板的挂载目录里。
 * 改勾选、技能和约定变了只换有变化的文件；取消勾选的整个目录删掉；卸下后每个文件和挂载前逐字相同；
 * 被手改过时先问；旧挂法能换成新的；插件还没登记上时已经挂着的不动。
 * 每种指向怎么写、怎么撤在 ./pointers 和 ./edit 的单测里，这里只看合起来对不对。
 * 运行：npm run test:unit
 */
import assert from 'node:assert/strict'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test, { type TestContext } from 'node:test'

const home = realpathSync(mkdtempSync(path.join(tmpdir(), 'ap-mounts-')))
process.on('exit', () => rmSync(home, { recursive: true, force: true }))
process.env.AGENT_PANEL_DATA = path.join(home, '.agent-panel')
process.env.HOME = home
process.env.USERPROFILE = home
for (const k of ['CLAUDE_CONFIG_DIR', 'CODEX_HOME', 'PI_CODING_AGENT_DIR']) delete process.env[k]

const { applyMountBlock, removeMountBlock, mountBlock, findMountBlock } = await import('../../shared/mounts/block.ts')
const { setEnabledPlugins, setInstalledPlugins } = await import('../../shared/plugins/index.ts')
const { PluginManifest } = await import('../../shared/plugins/types.ts')
const { entries, setPluginSkillSources } = await import('../bundled-skills.ts')
const { registerExternalMcp } = await import('../mcp-library/external.ts')
const { saveSharedDoc, sharedDocPath, writeSharedDoc } = await import('../shared-doc/index.ts')
const { panelSkillStore } = await import('../skills/config.ts')
const { readLedger, writeLedger } = await import('./ledger.ts')
const { checkedItems, mountAgent, mountsState, refreshMounts, setCategory, setPicks, unmountAgent, unmountAll } =
  await import('./index.ts')

const mount = path.join(home, '.agent-panel/mount')
const claudeMd = path.join(home, '.claude/CLAUDE.md')
const settings = path.join(home, '.claude/settings.json')
const codexMd = path.join(home, '.codex/AGENTS.md')
const codexToml = path.join(home, '.codex/config.toml')
const read = (f: string) => readFileSync(f, 'utf8')
const put = (f: string, text: string) => {
  mkdirSync(path.dirname(f), { recursive: true })
  writeFileSync(f, text)
}
const row = async (cli: string) => (await mountsState()).agents.find((r) => r.cli === cli)!
const problems = async (cli: string) => (await row(cli)).problems.map((p) => p.code)

/** 一个目录下每个文件和它的 inode：换一个文件总是写好再改名，inode 没变就是没动过 */
function files(dir: string) {
  const out = new Map<string, number>()
  for (const e of readdirSync(dir, { withFileTypes: true, recursive: true })) {
    const f = path.join(e.parentPath, e.name)
    if (e.isFile()) out.set(path.relative(dir, f).replaceAll('\\', '/'), statSync(f).ino)
  }
  return out
}
const changed = (a: Map<string, number>, b: Map<string, number>) =>
  [...new Set([...a.keys(), ...b.keys()])].filter((k) => a.get(k) !== b.get(k)).sort()

/** 一个带技能、自己带主机的工具组（GPT 生图那种）和一组还接不上的工具的插件 */
const TOOL = 'tool:demo.img'
const SKILL = 'skill:demo-img'
const GUARDS_OFF = { 'hook:p4-open': false, 'hook:verify': false, 'hook:lessons': false }
const demo = PluginManifest.parse({
  id: 'demo',
  name: '演示插件',
  version: '1.0.0',
  mount: {
    skills: { 'demo-img': { category: 'image', recommend: true, requires: ['img'], desc: '出图的写法' } },
    tools: [
      { id: 'img', label: '演示出图', category: 'image', recommend: true, via: 'external', tools: ['demo_generate'] },
      { id: 'ed', label: '编辑器', category: 'ue-editor', recommend: true, via: 'entry' },
    ],
  },
}) as never
put(
  path.join(home, 'plugins/demo/skills/media/demo-img/SKILL.md'),
  '---\nname: demo-img\ndescription: 要出图的时候\n---\n\n用 demo_generate 出图\n',
)
setPluginSkillSources([{ id: 'demo', dir: path.join(home, 'plugins/demo'), stamp: '1' }])
setInstalledPlugins([demo])
const plugin = (enabled: boolean) => setEnabledPlugins({ demo: { enabled, config: {} } } as never)
plugin(true)

/** 插件发的凭据：存在插件自己那里，插件关了再开还在 */
const clients = new Map<string, { id: string; name: string; clis: string[] }>()
let issued = 0
const start = () =>
  registerExternalMcp({
    source: 'plugin:demo',
    name: 'demoimg',
    server: (id) =>
      clients.has(id)
        ? {
            name: 'x',
            transport: 'stdio',
            command: 'node',
            args: ['/plugins/demo/host.mjs'],
            env: { KEY: id },
            url: '',
            headers: {},
          }
        : undefined,
    clients: () => [...clients.values()],
    issue: (name, clis) => {
      const c = { id: `key-${++issued}`, name, clis }
      clients.set(c.id, c)
      return c
    },
    revoke: (id) => void clients.delete(id),
    setClis: (id, clis) => {
      const c = clients.get(id)
      if (c) clients.set(id, { ...c, clis })
    },
  })
let stop = start()

/** 用户原来的配置：缩进、换行、结尾有没有换行都是他自己的 */
const MINE = {
  settings: '{\n    "model": "opus",\n    "permissions": { "allow": ["Bash(ls:*)"] }\n}',
  claudeMd: '# 我的约定',
  codexMd: '# 我自己的 Codex 约定\n\n- 回复用中文\n',
  codexToml: '# 我的\nmodel = "gpt-5"\n\n[mcp_servers.docs]\ncommand = "npx"\n',
}
/** 每个用例从同样的样子开始，结束时卸干净 */
function setup(t: TestContext) {
  put(settings, MINE.settings)
  put(claudeMd, MINE.claudeMd)
  put(codexMd, MINE.codexMd)
  put(codexToml, MINE.codexToml)
  t.after(async () => {
    for (const cli of Object.keys((await readLedger()).agents)) await unmountAgent(cli, { force: true })
    for (const cli of ['claude', 'codex']) await setPicks(cli, { reset: true })
    clients.clear()
  })
}
const untouched = () => {
  assert.equal(read(settings), MINE.settings)
  assert.equal(read(claudeMd), MINE.claudeMd)
  assert.equal(read(codexMd), MINE.codexMd)
  assert.equal(read(codexToml), MINE.codexToml)
  assert.ok(!existsSync(path.join(home, '.agents')), '面板建出来的技能目录空了就删掉')
}

test('标记块：接在末尾、原位换、删掉后和原文一模一样（有没有结尾换行、空文件都一样）', () => {
  const block = mountBlock({ docPath: '/d/shared/AGENTS.md' })
  for (const before of ['', '# 我的约定\n', '# 我的约定', '# 我的约定\n\n\n']) {
    const a = applyMountBlock(before, block)
    assert.ok(a.text.endsWith(`${block}\n`))
    assert.ok(a.text.startsWith(before))
    assert.equal(removeMountBlock(a.text, a.pad), before)
    // 再挂一次是原位换，不会出现两个块
    const again = applyMountBlock(a.text, mountBlock({ docPath: '/e/shared/AGENTS.md' }))
    assert.equal(again.text.match(/agent-panel:start/g)?.length, 1)
    assert.match(again.text, /\/e\/shared/)
    // 用户之后在块后面加的内容留着
    assert.equal(removeMountBlock(`${a.text}\n## 后加的\n`, a.pad), `${before}\n## 后加的\n`)
  }
  assert.equal(removeMountBlock('没有块'), '没有块')
})

test('挂上 Claude Code：挂载目录是一个本地插件市场，技能是去掉面板补充的副本；卸下后全部还原', async (t) => {
  setup(t)
  const before = await row('claude')
  assert.equal(before.status, 'unmounted')
  assert.ok(before.writes.length > 0, '没挂也列出将要写哪几处')
  assert.equal(clients.size, 0, '只是看一眼不发凭据')

  await mountAgent('claude')
  const r = await row('claude')
  assert.deepEqual([r.status, r.problems], ['mounted', []])
  const dir = path.join(mount, 'claude')
  const has = files(dir)
  const skills = r.checked.flatMap((id) => (id.startsWith('skill:') ? [id.slice(6)] : []))
  assert.ok(skills.includes('lua-code-style') && skills.includes('demo-img'), '推荐的都勾上了')
  assert.ok(!skills.includes('grilling'), '不推荐的不带')
  assert.deepEqual(
    readdirSync(path.join(dir, 'agent-panel/skills')).sort(),
    [...skills].sort(),
    '目录里正好是勾着的那些',
  )
  // 和随包的一样，只少面板补充
  const vcs = (await entries()).find((e) => e.name === 'project-vcs')!
  assert.ok(vcs.files.has('panel.md'))
  for (const [rel, buf] of vcs.files) {
    const f = path.join(dir, 'agent-panel/skills/project-vcs', rel)
    if (rel === 'panel.md' || rel.startsWith('panel/')) assert.ok(!existsSync(f), rel)
    else assert.ok(readFileSync(f).equals(buf), rel)
  }
  assert.ok(
    !/^version$/m.test(Object.keys(JSON.parse(read(`${dir}/agent-panel/.claude-plugin/plugin.json`))).join('\n')),
  )
  assert.equal(JSON.parse(read(`${dir}/.claude-plugin/marketplace.json`)).plugins[0].source, './agent-panel')
  // 工具在插件里，用的是刚发的那个凭据；放着凭据的只给自己读
  const mcp = `${dir}/agent-panel/.mcp.json`
  const [key] = clients.keys()
  assert.equal(clients.size, 1)
  assert.equal(JSON.parse(read(mcp)).mcpServers.demoimg.env.KEY, key)
  if (process.platform !== 'win32') assert.equal(statSync(mcp).mode & 0o777, 0o600)
  assert.ok(!r.writes.some((w) => w.text.includes(key!)), '页面上看不到凭据')
  // 约定从全局说明导入，指向挂载目录里它自己的那份
  assert.match(findMountBlock(read(claudeMd))!, /\n@~\/\.agent-panel\/mount\/claude\/AGENTS\.md\n/)
  assert.ok(has.has('AGENTS.md') && existsSync(path.join(mount, 'unmount.mjs')))
  assert.doesNotMatch(read(`${dir}/AGENTS.md`), /## 技能\n/, '技能已经是原生的，约定里不再列一份目录')
  // 自动保护的钩子跟着插件走，三个都取消了就没有这个文件；Agent 自己的配置不动
  const hooks = `${dir}/agent-panel/hooks/hooks.json`
  assert.deepEqual(Object.keys(JSON.parse(read(hooks)).hooks), [
    'PreToolUse',
    'PostToolUse',
    'PostToolUseFailure',
    'Stop',
  ])
  assert.ok(existsSync(path.join(mount, 'hook.mjs')))
  const own = read(settings)
  await setPicks('claude', { set: GUARDS_OFF })
  assert.deepEqual([existsSync(hooks), read(settings)], [false, own])

  await unmountAgent('claude')
  untouched()
  assert.ok(!existsSync(dir))
  assert.equal(clients.size, 0, '凭据跟着作废')
  assert.equal((await row('claude')).status, 'unmounted')
})

test('改勾选：联动一起算，目录里只动有变化的；取消勾选的整个目录删掉；没变化时一个文件都不动', async (t) => {
  setup(t)
  await mountAgent('claude')
  const dir = path.join(mount, 'claude')
  const mcp = 'agent-panel/.mcp.json'
  let now = files(dir)
  const step = () => {
    const [old, next] = [now, files(dir)]
    now = next
    return changed(old, next)
  }

  // 取消工具：要它的技能跟着取消，凭据作废
  await setPicks('claude', { set: { [TOOL]: false } })
  assert.deepEqual(step(), [mcp, 'agent-panel/skills/demo-img/SKILL.md'])
  assert.ok(!existsSync(path.join(dir, 'agent-panel/skills/demo-img')), '空目录也不留')
  assert.equal(clients.size, 0)
  let r = await row('claude')
  assert.ok(!r.checked.includes(TOOL) && !r.checked.includes(SKILL))

  // 勾技能：把工具带上，发一个新凭据
  await setPicks('claude', { set: { [SKILL]: true } })
  assert.deepEqual(step(), [mcp, 'agent-panel/skills/demo-img/SKILL.md'])
  assert.equal(clients.size, 1)
  r = await row('claude')
  assert.ok(r.checked.includes(TOOL) && r.checked.includes(SKILL))

  await setPicks('claude', { set: { 'skill:grilling': true } })
  const added = step()
  assert.ok(added.length > 0 && added.every((f) => f.startsWith('agent-panel/skills/grilling/')))
  await refreshMounts()
  assert.deepEqual(step(), [], '内容没变，正在读它的会话不受影响')
  await saveSharedDoc({ body: '## 新的约定\n都用中文' })
  await refreshMounts()
  assert.deepEqual(step(), ['AGENTS.md'])
  assert.match(read(path.join(dir, 'AGENTS.md')), /## 新的约定\n都用中文/)
  await saveSharedDoc({ body: null })

  // 恢复推荐；这一个 Agent 改的不影响另一个
  await setPicks('claude', { reset: true })
  assert.ok(!existsSync(path.join(dir, 'agent-panel/skills/grilling')))
  assert.ok(!existsSync(path.join(mount, 'codex')), '没挂的不生成')
})

test('Codex：技能目录里一个链接、MCP 写进 config.toml、全局说明里带短索引；没勾通用约定就不写那一段', async (t) => {
  setup(t)
  // 以前「一键接入」写的同名条目：换成新的，旧凭据作废
  clients.set('old', { id: 'old', name: 'Codex · 本机', clis: ['codex'] })
  put(
    codexToml,
    `${MINE.codexToml}\n[mcp_servers.demoimg]\ncommand = "node"\nargs = ["/plugins/demo/host.mjs"]\n\n[mcp_servers.demoimg.env]\nKEY = "old"\n`,
  )
  assert.deepEqual((await row('codex')).blocked, {})
  await mountAgent('codex')
  assert.deepEqual(
    [...clients.values()].map((c) => c.id === 'old'),
    [false],
  )
  const toml = read(codexToml)
  assert.equal(toml.match(/\[mcp_servers\.demoimg\]/g)?.length, 1)
  assert.ok(toml.includes([...clients.keys()][0]!) && toml.startsWith(MINE.codexToml.trimEnd()))

  const link = path.join(home, '.agents/skills/agent-panel')
  assert.equal(realpathSync(link), path.join(mount, 'codex/skills'))
  assert.ok(existsSync(path.join(link, 'demo-img/SKILL.md')))
  // 它的技能清单里只有名字：什么时候用写在全局说明的那一段里
  const block = findMountBlock(read(codexMd))!
  assert.match(block, /- `\$lua-code-style`：写或改 Lua 代码时/)
  assert.match(block, /- `\$demo-img`：要出图的时候\n/, '插件没登记说明的用 SKILL.md 里写的')
  assert.doesNotMatch(block, /技能索引/)
  // 自动保护的钩子写在它自己的配置里，用户点过信任才跑：算挂上了，提醒一句
  assert.equal(toml.match(/mount\/hook\.mjs/g)?.length, 3)
  assert.deepEqual([(await row('codex')).status, await problems('codex')], ['mounted', ['untrusted']])

  // 勾选变了，那一段跟着变；没勾约定时不往全局说明里写
  await setPicks('codex', { set: { 'skill:grilling': true, 'skill:lua-code-style': false } })
  assert.match(read(codexMd), /\$grilling/)
  assert.doesNotMatch(read(codexMd), /\$lua-code-style/)
  await setPicks('codex', { set: { rules: false } })
  assert.equal(read(codexMd), MINE.codexMd)
  assert.doesNotMatch(read(path.join(mount, 'codex/AGENTS.md')), /^## /m)
  await setPicks('codex', { set: GUARDS_OFF })
  assert.doesNotMatch(read(codexToml), /hooks/)
  assert.deepEqual(await problems('codex'), [])

  await unmountAgent('codex')
  // 旧条目是面板写的，拿掉以后就是用户原来的样子
  assert.equal(read(codexToml).trimEnd(), MINE.codexToml.trimEnd())
  put(codexToml, MINE.codexToml)
  untouched()

  // 用户自己已经有同名的：这一组用不了，要它的技能也不带
  put(codexToml, `${MINE.codexToml}\n[mcp_servers.demoimg]\ncommand = "my-own"\n`)
  const r = await row('codex')
  assert.deepEqual(r.blocked, { [TOOL]: 'taken' })
  assert.ok(!r.checked.includes(TOOL) && !r.checked.includes(SKILL))
})

test('有手改过的：后台不动它，挂载和卸下先问；全部卸下留着手改的，确认后才撤', async (t) => {
  setup(t)
  await setPicks('codex', { set: GUARDS_OFF })
  await mountAgent('codex')
  await mountAgent('claude')
  put(codexMd, read(codexMd).replace('开始任何任务之前', '有空的时候'))
  assert.deepEqual([(await row('codex')).status, await problems('codex')], ['broken', ['changed']])
  // 改勾选只换挂载目录里的内容，被改过的配置不去碰
  const toml = read(codexToml)
  await setPicks('codex', { set: { [TOOL]: false } })
  assert.match(read(codexMd), /有空的时候/)
  assert.equal(read(codexToml), toml)
  assert.equal(clients.size, 2, '配置里还写着它，凭据不能先作废')
  assert.ok(!existsSync(path.join(mount, 'codex/skills/demo-img')))
  await assert.rejects(unmountAgent('codex'), /被改过|been edited/)
  await assert.rejects(mountAgent('codex'), /被改过|been edited/)

  await unmountAll()
  assert.equal((await row('claude')).status, 'unmounted')
  assert.match(read(codexMd), /有空的时候/)
  assert.equal(read(codexToml), MINE.codexToml, '没被改过的照样撤')
  assert.equal((await row('codex')).status, 'broken')
  const left = read(codexMd)
  await refreshMounts()
  assert.equal(read(codexMd), left, '已经在卸了，不再往里补写')

  await mountAgent('codex', { force: true })
  assert.deepEqual([(await row('codex')).status, await problems('codex')], ['mounted', []])
  put(codexMd, read(codexMd).replace('开始任何任务之前', '有空的时候'))
  await unmountAgent('codex', { force: true })
  untouched()
})

test('旧挂法：照旧能用、列出换过去会少掉的技能；换成新的时当场勾回来', async (t) => {
  setup(t)
  // 旧版本挂上去的样子：一段指引指到 shared/AGENTS.md，账由迁移换过格式（server/migrations/0026-agent-mounts.ts）
  const { blockHash } = await import('./edit/writes.ts')
  const old = mountBlock({ docPath: '~/.agent-panel/shared/AGENTS.md', importSyntax: '@{path}' })
  const { text, pad } = applyMountBlock(MINE.claudeMd, old)
  put(claudeMd, text)
  const file = claudeMd.replaceAll('\\', '/')
  await writeLedger({
    version: 2,
    agents: {
      claude: {
        via: 'doc',
        at: '2026-12-01T00:00:00.000Z',
        writes: [{ kind: 'doc', file, hash: blockHash(old), style: 'import', pad }],
        created: [file],
        clients: {},
      },
    },
  })
  await writeSharedDoc()
  rmSync(sharedDocPath())
  const r = await row('claude')
  assert.equal(r.status, 'legacy')
  assert.ok(r.lost!.includes('grilling') && !r.lost!.includes('lua-code-style'))
  await refreshMounts()
  assert.ok(existsSync(sharedDocPath()), '还有人指着旧的那份，继续更新')
  assert.equal(read(claudeMd), text, '不替用户换')
  assert.ok(!existsSync(path.join(mount, 'claude')))

  await mountAgent('claude', { picks: { 'skill:grilling': true } })
  const next = await row('claude')
  assert.deepEqual([next.status, next.problems, next.lost], ['mounted', [], undefined])
  assert.equal(read(claudeMd).match(/agent-panel:start/g)?.length, 1)
  assert.match(read(claudeMd), /mount\/claude\/AGENTS\.md/)
  assert.ok(existsSync(path.join(mount, 'claude/agent-panel/skills/grilling/SKILL.md')))
  await unmountAgent('claude')
  untouched()
})

test('插件还没登记上、关了又打开：已经挂着的配置不动，一直用同一个凭据', async (t) => {
  setup(t)
  await mountAgent('claude')
  await mountAgent('codex')
  const [a, b] = [files(path.join(mount, 'claude')), read(codexToml)]
  const keys = [...clients.keys()]
  // 面板刚启动：先生成挂载目录，插件后登记
  stop()
  await refreshMounts()
  assert.deepEqual(changed(a, files(path.join(mount, 'claude'))), [])
  assert.equal(read(codexToml), b)
  stop = start()
  await refreshMounts()
  assert.deepEqual(changed(a, files(path.join(mount, 'claude'))), [])

  // 插件关了：技能和工具都撤掉；再打开接着用原来的凭据（ChatGPT 对话、保存目录跟着它走）
  stop()
  plugin(false)
  await refreshMounts()
  assert.doesNotMatch(read(path.join(mount, 'claude/agent-panel/.mcp.json')), /demoimg/)
  assert.ok(!existsSync(path.join(mount, 'claude/agent-panel/skills/demo-img')))
  assert.doesNotMatch(read(codexToml), /demoimg/)
  plugin(true)
  stop = start()
  await refreshMounts()
  assert.deepEqual([...clients.keys()], keys)
  // 写回来的那一条排到了 panel-tools 后面，内容和关之前一样
  const lines = (text: string) => text.split('\n').sort().join('\n')
  assert.equal(lines(read(codexToml)), lines(b))
  assert.deepEqual([await problems('claude'), await problems('codex')], [[], ['untrusted']])
})

test('经面板入口的几组合用一条 panel-tools：全取消、卸下时凭据跟着没；配置里那一条撤不掉时凭据留着', async (t) => {
  setup(t)
  const key = path.join(mount, 'keys/codex.json')
  const table = () => read(codexToml).match(/\[mcp_servers\.panel-tools\]/g)?.length ?? 0
  const ids = ['tool:panel.knowledge', 'tool:panel.custom', 'tool:panel.p4', 'tool:panel.build', 'tool:demo.ed']
  // 自动保护的钩子也用这份凭据，这里只看工具
  await setPicks('codex', { set: GUARDS_OFF })
  const all = (on: boolean) => ({ set: Object.fromEntries(ids.map((id) => [id, on])) })
  assert.equal((await checkedItems('codex')).size, 0, '没挂载')
  await mountAgent('codex')
  assert.deepEqual([table(), existsSync(key), existsSync(path.join(mount, 'bridge.mjs'))], [1, true, true])
  assert.deepEqual([...(await checkedItems('codex'))].filter((id) => ids.includes(id)).sort(), [...ids].sort())

  // 用户手改过那一条：不替他动配置，凭据也得留着，不然那一条一直报错
  const ours = read(codexToml)
  put(codexToml, ours.replace('--agent', '--agent2'))
  await setPicks('codex', all(false))
  assert.deepEqual([table(), existsSync(key)], [1, true])
  assert.equal((await checkedItems('codex')).has(ids[0]), false, '勾选马上算数')
  await unmountAll()
  assert.deepEqual([table(), existsSync(key)], [1, true])
  assert.equal((await checkedItems('codex')).size, 0)
  put(codexToml, read(codexToml).replace('--agent2', '--agent'))
  await unmountAgent('codex')
  assert.deepEqual([table(), existsSync(key)], [0, false])

  await setPicks('codex', all(true))
  await mountAgent('codex')
  await setPicks('codex', all(false))
  assert.deepEqual([table(), existsSync(key)], [0, false])
})

test('用户自己有一条叫 panel-tools 的：不盖掉他的，经面板入口的几组都不挂', async (t) => {
  setup(t)
  const mine = `${MINE.codexToml}\n[mcp_servers.panel-tools]\ncommand = "mine"\n`
  put(codexToml, mine)
  await setPicks('codex', { set: GUARDS_OFF })
  await mountAgent('codex')
  const r = await row('codex')
  assert.deepEqual([r.blocked['tool:panel.knowledge'], r.blocked['tool:demo.ed']], ['taken', 'taken'])
  assert.match(read(codexToml), /command = "mine"/)
  assert.ok(!existsSync(path.join(mount, 'keys/codex.json')))
  await unmountAgent('codex')
  assert.equal(read(codexToml), mine)
  put(codexToml, MINE.codexToml)
})

test('用户自己的钩子写在一行里的：自动保护接不上，只标它们用不了，别的照样挂、照样还原', async (t) => {
  setup(t)
  const mine = `${MINE.codexToml}\n[hooks]\nStop = [{ hooks = [{ type = "command", command = "mine" }] }]\n`
  put(codexToml, mine)
  await mountAgent('codex')
  const r = await row('codex')
  assert.deepEqual(
    [r.status, r.blocked['hook:p4-open'], r.blocked['hook:verify']],
    ['mounted', ...Array(2).fill('inline-hooks')],
  )
  assert.ok(!r.checked.includes('hook:p4-open') && r.checked.includes(SKILL))
  assert.doesNotMatch(read(codexToml), /hook\.mjs/)
  await unmountAgent('codex')
  assert.equal(read(codexToml), mine)
  put(codexToml, MINE.codexToml)
})

test('没有新挂法的 Agent 只写一段指引；约定里带技能目录，不列关掉的', async (t) => {
  setup(t)
  const pi = path.join(home, '.pi/agent/AGENTS.md')
  assert.equal((await row('pi')).native, false)
  await setPicks('pi', { set: { 'skill:grilling': false } })
  await mountAgent('pi')
  const doc = read(path.join(mount, 'pi/AGENTS.md'))
  assert.match(doc, /- `project-testing`：.+\n {2}\/.+\/project-testing\/SKILL\.md/)
  assert.match(findMountBlock(read(pi))!, /mount\/pi\/AGENTS\.md`[\s\S]*技能索引/)
  assert.equal((await row('pi')).status, 'mounted')
  await unmountAgent('pi')
  assert.ok(!existsSync(pi), '文件是面板建的，空了就删')
})

test('用户自己的技能进「我的」、默认不带；能挪分类；挂着的时候新冒出来的标「新」', async (t) => {
  setup(t)
  await mountAgent('claude')
  assert.deepEqual((await row('claude')).fresh, [])
  put(path.join(panelSkillStore(), 'my-notes/SKILL.md'), '---\nname: my-notes\ndescription: 写周报\n---\n\n按格式写\n')
  const item = async () => (await mountsState()).items.find((i) => i.id === 'skill:my-notes')!
  assert.deepEqual([(await item()).category, (await item()).source, (await item()).recommend], ['mine', 'mine', false])
  const r = await row('claude')
  assert.deepEqual([r.fresh, r.checked.includes('skill:my-notes')], [['skill:my-notes'], false])
  await setCategory('skill:my-notes', 'common')
  assert.equal((await item()).category, 'common')
  await setPicks('claude', { set: { 'skill:my-notes': true } })
  assert.deepEqual((await row('claude')).fresh, [])
  assert.ok(existsSync(path.join(mount, 'claude/agent-panel/skills/my-notes/SKILL.md')))
  await assert.rejects(setCategory('skill:my-notes', '没有这一类'))
})
