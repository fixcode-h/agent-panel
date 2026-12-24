/**
 * 往 Claude Code / Codex 的配置里写指向再撤掉（ADR 0113）：撤完每个文件和挂载前逐字相同，用户自己改的、
 * CLI 后来写的都留着；中途失败全部退回；读不通、有同名的不写。用临时目录当用户目录
 */
import assert from 'node:assert/strict'
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test, { beforeEach } from 'node:test'
import type { McpServer } from '../../../shared/library.ts'
import type { AgentMount } from '../../../shared/mounts/ledger.ts'

const home = mkdtempSync(path.join(os.tmpdir(), 'ap-pointers-'))
process.on('exit', () => rmSync(home, { recursive: true, force: true }))
process.env.AGENT_PANEL_DATA = path.join(home, 'data')
process.env.HOME = home
process.env.USERPROFILE = home
for (const k of ['CLAUDE_CONFIG_DIR', 'CODEX_HOME', 'PI_CODING_AGENT_DIR']) delete process.env[k]

const { getCli } = await import('../../../shared/clis.ts')
const { setLang } = await import('../../../shared/i18n.ts')
const { mountBlock } = await import('../../../shared/mounts/block.ts')
const { PLUGIN_ENTRY_ENV } = await import('../../../shared/mcp-library/plugin-entry.ts')
const { applyWrites, inspectWrites, plannedWrites, takenServers, undoWrites } = await import('./index.ts')
const { makeLink, syncCopy } = await import('./links.ts')
const { linkState, linkTarget } = await import('../edit/link.ts')
const { MOUNT_MARK } = await import('../edit/mark.ts')
const { readOutsideLedger } = await import('../../cli/outside.ts')

setLang('zh')
const at = (f: string) => path.join(home, f)
const put = (f: string, text: string) => {
  mkdirSync(path.dirname(at(f)), { recursive: true })
  writeFileSync(at(f), text)
}
const get = (f: string) => readFileSync(at(f), 'utf8')
/** 用户目录里现在有的全部东西（面板的数据目录除外）：文件是内容，目录和链接写成记号 */
function snap(dir = home, out: Record<string, string> = {}) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    const rel = path.relative(home, p)
    if (rel === 'data') continue
    if (e.isSymbolicLink()) out[rel] = `-> ${readlinkSync(p)}`
    else if (e.isDirectory()) {
      out[`${rel}/`] = ''
      snap(p, out)
    } else out[rel] = readFileSync(p, 'utf8')
  }
  return out
}

const stdio = (name: string, env: Record<string, string> = {}): McpServer => ({
  name,
  transport: 'stdio',
  command: 'node',
  args: ['C:\\p\\mcp.mjs'],
  env,
  url: '',
  headers: {},
})
const GPT = stdio('gptimage', { [PLUGIN_ENTRY_ENV]: 'gpt-image', TOKEN: 'sk-xxxx' })
const REMOTE: McpServer = {
  ...stdio('my-docs'),
  transport: 'http',
  command: '',
  args: [],
  url: 'http://127.0.0.1:1/mcp',
}

interface Opts {
  servers?: McpServer[]
  skills?: string[]
  rules?: boolean
  data?: string
  guards?: boolean
}
const input = (cli: string, o: Opts = {}) => {
  const def = getCli(cli)!
  const dir = `${(o.data ?? at('data')).replaceAll('\\', '/')}/mount/${cli}`
  mkdirSync(`${dir}/skills/gpt-image`, { recursive: true })
  writeFileSync(`${dir}/skills/gpt-image/SKILL.md`, 'x')
  writeFileSync(`${dir}/AGENTS.md`, 'x')
  const block = mountBlock({ docPath: `${dir}/AGENTS.md`, importSyntax: def.globalDocImport, native: true })
  return {
    def,
    dir,
    ...(o.rules !== false && { block }),
    skills: o.skills ?? ['gpt-image'],
    servers: o.servers ?? [GPT],
    guards: o.guards,
  }
}
const mount = (r: Awaited<ReturnType<typeof applyWrites>>): AgentMount => ({ via: 'native', at: '', clients: {}, ...r })
const codes = async (cli: string, m: AgentMount) => (await inspectWrites(getCli(cli)!, m)).map((p) => p.code)

beforeEach(() => {
  for (const e of readdirSync(home)) if (e !== 'data') rmSync(at(e), { recursive: true, force: true })
})

const CLAUDE: Record<string, Record<string, string>> = {
  什么都没有: {},
  '平常的设置，全局说明没有结尾换行': {
    '.claude/settings.json':
      '{\n  "model": "opus",\n  "permissions": {\n    "allow": [\n      "Bash(ls:*)"\n    ]\n  }\n}\n',
    '.claude/CLAUDE.md': '# 我的约定',
  },
  'CRLF、四格缩进、已经有上级键': {
    '.claude/settings.json':
      '{\r\n    "enabledPlugins": { "a@b": true },\r\n    "extraKnownMarketplaces": {},\r\n    "permissions": { "deny": [] }\r\n}\r\n',
    '.claude/CLAUDE.md': '# 我的约定\r\n\r\n- 回复用中文\r\n',
  },
  空文件和空对象: { '.claude/settings.json': '{}', '.claude/CLAUDE.md': '' },
}
const CODEX: Record<string, Record<string, string>> = {
  什么都没有: {},
  平常的配置: {
    '.codex/config.toml': 'model = "gpt-5"\n\n\n[projects."/w"]\ntrust_level = "trusted"\n',
    '.codex/AGENTS.md': '# mine\n\n\n',
    '.agents/skills/mine/SKILL.md': 'x',
  },
  'CRLF、没有结尾换行、已经有别的服务': {
    '.codex/config.toml': '[mcp_servers.mine]\r\ncommand = "x"\r\n\r\n[tui]\r\na = 1',
    '.codex/AGENTS.md': '# mine\r\n',
  },
}

test('挂上再卸下：每个文件逐字相同，面板新建的文件和目录都不留', async () => {
  for (const [cli, cases] of Object.entries({ claude: CLAUDE, codex: CODEX }))
    for (const [name, files] of Object.entries(cases)) {
      for (const e of readdirSync(home)) if (e !== 'data') rmSync(at(e), { recursive: true, force: true })
      for (const [f, text] of Object.entries(files)) put(f, text)
      const before = snap()
      const a = input(cli, { servers: [GPT, REMOTE], guards: true })
      const m = mount(await applyWrites(a, undefined, false))
      // 钩子写在 Agent 自己配置里的，要等用户点信任
      assert.deepEqual(await codes(cli, m), cli === 'codex' ? ['untrusted'] : [], `${cli} ${name}`)
      // 再写一次什么都不变，账也不变
      const mounted = snap()
      assert.deepEqual(mount(await applyWrites(a, m, false)), m, `${cli} ${name}`)
      assert.deepEqual(snap(), mounted)
      // 账本存成 JSON 再读回来照样能撤
      assert.deepEqual(await undoWrites(cli, JSON.parse(JSON.stringify(m)), false), { left: [] })
      assert.deepEqual(snap(), before, `${cli} ${name}`)
    }
})

test('Claude Code：登记市场和插件、放行；它自己记下的市场和插件卸下时一起清，别人的市场留着', async () => {
  put('.claude/settings.json', '{\n  "model": "opus"\n}\n')
  const a = input('claude')
  const m = mount(await applyWrites(a, undefined, false))
  const s = JSON.parse(get('.claude/settings.json'))
  assert.deepEqual(s.extraKnownMarketplaces, { 'agent-panel': { source: { source: 'directory', path: a.dir } } })
  assert.deepEqual(s.enabledPlugins, { 'agent-panel@agent-panel': true })
  assert.deepEqual(s.permissions.allow, ['mcp__plugin_agent-panel_gptimage'])
  assert.match(get('.claude/CLAUDE.md'), /@.*mount\/claude\/AGENTS\.md/)
  // CLI 自己写的记录（实测的样子）
  const known = (extra = {}) =>
    JSON.stringify(
      { 'agent-panel': { source: { source: 'directory', path: a.dir }, installLocation: a.dir }, ...extra },
      null,
      2,
    )
  const installed = JSON.stringify({ version: 2, plugins: { 'agent-panel@agent-panel': [{ scope: 'user' }] } }, null, 2)
  put('.claude/plugins/known_marketplaces.json', known())
  put('.claude/plugins/installed_plugins.json', installed)
  await undoWrites('claude', m, false)
  assert.deepEqual(snap(), { '.claude/': '', '.claude/settings.json': '{\n  "model": "opus"\n}\n' })

  // 用户后来又加了别的市场：只清我们那一条
  const m2 = mount(await applyWrites(a, undefined, false))
  put('.claude/plugins/known_marketplaces.json', known({ other: { source: { source: 'github', repo: 'a/b' } } }))
  await undoWrites('claude', m2, false)
  assert.deepEqual(Object.keys(JSON.parse(get('.claude/plugins/known_marketplaces.json'))), ['other'])
  // 市场被另一个数据目录登记走了：那条不是我们的
  const m3 = mount(await applyWrites(a, undefined, false))
  const theirs = known().replaceAll(a.dir, '/other/mount/claude')
  put('.claude/plugins/known_marketplaces.json', theirs)
  await undoWrites('claude', m3, false)
  assert.equal(get('.claude/plugins/known_marketplaces.json'), theirs)

  // 数据目录挪了位置：它记着的旧地址要清掉，不然下一个会话照旧的找、什么都读不到。新路径里有空格，导入那一行要转义
  rmSync(at('.claude/plugins'), { recursive: true })
  const m4 = mount(await applyWrites(a, undefined, false))
  put('.claude/plugins/known_marketplaces.json', known())
  const moved = mount(await applyWrites(input('claude', { data: at('data/a b') }), m4, false))
  assert.ok(!JSON.stringify(snap()).includes(a.dir))
  assert.match(get('.claude/CLAUDE.md'), /^@\S*\/a\\ b\/mount\/claude\/AGENTS\.md$/m)
  assert.deepEqual(await codes('claude', moved), [])
})

test('Codex：链接、带说明注释的条目；它后来写的信任和界面设置留着；改勾选多的撤、少的写', async () => {
  put('.codex/config.toml', 'model = "gpt-5"\n')
  const a = input('codex', { servers: [GPT, REMOTE] })
  let m = mount(await applyWrites(a, undefined, false))
  assert.equal(readlinkSync(at('.agents/skills/agent-panel')), path.resolve(`${a.dir}/skills`))
  const text = get('.codex/config.toml')
  assert.match(text, /# agent-panel:mount .*\n\[mcp_servers\.gptimage\]\ncommand = "node"/)
  // 远程条目带 env_vars 时 Codex 整个起不来（0.180 实测）
  assert.equal(text.match(/env_vars/g)?.length, 1)
  assert.equal(text.match(/default_tools_approval_mode = "approve"/g)?.length, 2)
  const later = '\n[projects."/w"]\ntrust_level = "trusted"\n'
  writeFileSync(at('.codex/config.toml'), text + later)
  assert.deepEqual(await codes('codex', m), [])
  // 取消一个服务和全部技能、约定
  m = mount(await applyWrites(input('codex', { servers: [REMOTE], skills: [], rules: false }), m, false))
  assert.deepEqual(
    m.writes.map((w) => w.kind),
    ['toml-table'],
  )
  assert.ok(!existsSync(at('.agents/skills/agent-panel')) && !existsSync(at('.codex/AGENTS.md')))
  assert.ok(!get('.codex/config.toml').includes('gptimage'))
  // 再全勾回来、再卸下
  m = mount(await applyWrites(a, m, false))
  assert.deepEqual(await codes('codex', m), [])
  await undoWrites('codex', m, false)
  assert.deepEqual(snap(), { '.codex/': '', '.codex/config.toml': `model = "gpt-5"\n${later}` })
})

/** 用户在 Codex 里点了「全部信任」以后它写的样子（codex-cli 0.180.0 实测） */
const trusted = (text: string, groups: Record<string, number>) =>
  `${text}\n[hooks.state]\n${Object.entries(groups)
    .map(([k, g]) => `\n[hooks.state."${at('.codex/config.toml')}:${k}:${g}:0"]\ntrusted_hash = "sha256:${k}${g}"\n`)
    .join('')}`

test('Codex 的钩子：没点信任要提醒，点过就不提醒；换命令、卸下都带走我们的信任，用户自己的钩子和信任不动', async () => {
  const own = 'model = "gpt-5"\n\n[[hooks.Stop]]\n[[hooks.Stop.hooks]]\ntype = "command"\ncommand = "mine"\n'
  put('.codex/config.toml', own)
  const on = { guards: true, skills: [], rules: false }
  let m = mount(await applyWrites(input('codex', on), undefined, false))
  assert.deepEqual(
    m.writes.map((w) => w.kind),
    ['toml-table', 'toml-items', 'toml-items', 'toml-items'],
  )
  assert.deepEqual(await codes('codex', m), ['untrusted'])
  const all = { pre_tool_use: 0, post_tool_use: 0, stop: 0 }
  const seen = trusted(get('.codex/config.toml'), { ...all, stop: 1 }).replace(
    '[hooks.state]\n',
    `[hooks.state]\n\n[hooks.state."${at('.codex/config.toml')}:stop:0:0"]\ntrusted_hash = "sha256:mine"\n`,
  )
  put('.codex/config.toml', seen)
  assert.deepEqual(await codes('codex', m), [])
  // 再勾一次什么都不变：不能让用户重新信任
  m = mount(await applyWrites(input('codex', on), m, false))
  assert.equal(get('.codex/config.toml'), seen)

  // 数据目录挪过：原来写的命令指着旧地方。换成新的以后旧的信任对不上了，留着会以为已经信任过
  const old = (x: string) => x.replaceAll('/mount/hook.mjs', '/old/mount/hook.mjs')
  put('.codex/config.toml', old(seen))
  m = mount(await applyWrites(input('codex', on), JSON.parse(old(JSON.stringify(m))), false))
  const moved = get('.codex/config.toml')
  assert.deepEqual(moved.match(/sha256:\w+/g), ['sha256:mine'])
  assert.doesNotMatch(moved, /old\/mount/)
  assert.deepEqual(await codes('codex', m), ['untrusted'])
  // 只取消自动保护：别的留着
  m = mount(await applyWrites(input('codex', { ...on, guards: false }), m, false))
  assert.deepEqual([m.writes.map((w) => w.kind), await codes('codex', m)], [['toml-table'], []])
  await undoWrites('codex', m, false)
  const mine = `\n[hooks.state."${at('.codex/config.toml')}:stop:0:0"]\ntrusted_hash = "sha256:mine"\n`
  assert.equal(get('.codex/config.toml').replace(/\n+$/, '\n'), `${own}\n[hooks.state]\n${mine}`)

  // 行内写法接不上：说清楚怎么改，一处都不写
  put('.codex/config.toml', '[hooks]\nStop = []\n')
  const before = snap()
  await assert.rejects(applyWrites(input('codex', { guards: true }), undefined, false), /hooks\.Stop.*行内写法/)
  assert.deepEqual(snap(), before)
})

test('旧挂载换成新的：原来那一段原位换掉，卸下后和最早一样', async () => {
  const mine = '# mine\n'
  const old = mountBlock({ docPath: '/old/shared/AGENTS.md' })
  put('.codex/AGENTS.md', `${mine}\n${old}\n## 后加的\n`)
  const file = at('.codex/AGENTS.md').replaceAll('\\', '/')
  const { createHash } = await import('node:crypto')
  const hash = createHash('sha256').update(old).digest('hex')
  const prev: AgentMount = {
    via: 'doc',
    at: '',
    writes: [{ kind: 'doc', file, hash, style: 'pointer', pad: 1 }],
    created: [file],
    clients: {},
  }
  const m = mount(await applyWrites(input('codex'), prev, false))
  assert.ok(!get('.codex/AGENTS.md').includes('/old/shared'))
  assert.ok(get('.codex/AGENTS.md').endsWith('## 后加的\n'))
  await undoWrites('codex', m, false)
  assert.equal(get('.codex/AGENTS.md'), `${mine}## 后加的\n`)
})

test('用户改过我们写的那几处：不擅自动；确认后照做，别的内容不受影响', async () => {
  put('.claude/settings.json', '{\n  "model": "opus"\n}\n')
  put('.codex/config.toml', 'model = "gpt-5"\n')
  const c = mount(await applyWrites(input('claude'), undefined, false))
  const x = mount(await applyWrites(input('codex'), undefined, false))
  put('.claude/CLAUDE.md', get('.claude/CLAUDE.md').replace('@', '看 @'))
  put(
    '.claude/settings.json',
    get('.claude/settings.json').replace('"agent-panel@agent-panel": true', '"agent-panel@agent-panel": false'),
  )
  put('.codex/config.toml', get('.codex/config.toml').replace('tool_timeout_sec = 120', 'tool_timeout_sec = 9'))
  assert.deepEqual(await codes('claude', c), ['changed', 'changed'])
  assert.deepEqual(await inspectWrites(getCli('codex')!, x), [
    { code: 'changed', file: at('.codex/config.toml'), detail: 'mcp_servers.gptimage' },
  ])
  const before = snap()
  await assert.rejects(applyWrites(input('claude'), c, false), /被改过/)
  await assert.rejects(applyWrites(input('codex', { servers: [] }), x, false), /被改过/)
  assert.deepEqual(snap(), before, '没确认之前一处都不动')
  // 不确认就卸：改过的留着，其余全撤
  const { left } = await undoWrites('claude', c, false)
  assert.deepEqual(left.map((w) => w.kind).sort(), ['doc', 'json-key'])
  assert.deepEqual(JSON.parse(get('.claude/settings.json')), {
    model: 'opus',
    enabledPlugins: { 'agent-panel@agent-panel': false },
  })
  // 确认后把剩下的撤完
  assert.deepEqual(await undoWrites('claude', { ...c, writes: left }, true), { left: [] })
  const again = mount(await applyWrites(input('codex'), x, true))
  assert.match(get('.codex/config.toml'), /tool_timeout_sec = 120/)
  await undoWrites('codex', again, false)
  assert.deepEqual(snap(), {
    '.claude/': '',
    '.claude/settings.json': '{\n  "model": "opus"\n}\n',
    '.codex/': '',
    '.codex/config.toml': 'model = "gpt-5"\n',
  })
})

test('中途失败：已经写的全部退回，一个文件都不多', async () => {
  put('.codex/config.toml', 'model = "gpt-5"')
  put('.codex/AGENTS.md', '# mine')
  put('.agents', '这里是个文件，建不了技能目录')
  const before = snap()
  await assert.rejects(applyWrites(input('codex'), undefined, false), /写不进 .*agent-panel/)
  assert.deepEqual(snap(), before)

  // 都写好了、账没记成：配置也退回，不留几处账上没有的；卸下时同样退回，还能再卸
  rmSync(at('.agents'))
  const fresh = snap()
  const noDisk = () => Promise.reject(new Error('盘满了'))
  for (const cli of ['claude', 'codex']) {
    await assert.rejects(applyWrites(input(cli), undefined, false, noDisk), /盘满了/)
    assert.deepEqual(snap(), fresh, cli)
    const m = mount(await applyWrites(input(cli), undefined, false))
    const mounted = snap()
    await assert.rejects(undoWrites(cli, m, false, noDisk), /盘满了/)
    assert.deepEqual(snap(), mounted, cli)
    await undoWrites(cli, m, false)
    assert.deepEqual(snap(), fresh, cli)
  }
})

test('读不通的配置、写不进去的写法：不写，说清哪个文件；别的文件也不动', async () => {
  const cases: [string, string, string, RegExp][] = [
    ['claude', '.claude/settings.json', '{\n  // 注释\n  "a": 1\n}', /settings\.json 读不通/],
    ['claude', '.claude/settings.json', '{ "permissions": { "allow": "all" } }', /permissions\.allow/],
    ['codex', '.codex/config.toml', 'model = ', /config\.toml 读不通.*line 1/],
    ['codex', '.codex/config.toml', 'mcp_servers = { a = { command = "x" } }\n', /mcp_servers/],
  ]
  for (const [cli, file, text, why] of cases) {
    put(file, text)
    const before = snap()
    await assert.rejects(applyWrites(input(cli), undefined, false), why)
    assert.deepEqual(snap(), before)
  }
  writeFileSync(at('.codex/config.toml'), Buffer.from([0x61, 0xff, 0xfe]))
  await assert.rejects(applyWrites(input('codex'), undefined, false), /not UTF-8/)
  // 挂上以后才坏的：卸下时留在账上，修好再撤；能撤的先撤
  put('.codex/config.toml', '')
  const m = mount(await applyWrites(input('codex'), undefined, false))
  const good = get('.codex/config.toml')
  put('.codex/config.toml', `${good}x = `)
  assert.deepEqual(await codes('codex', m), ['unreadable'])
  const { left } = await undoWrites('codex', m, true)
  assert.deepEqual(
    left.map((w) => w.kind),
    ['toml-table'],
  )
  assert.ok(!existsSync(at('.agents')))
  put('.codex/config.toml', good)
  await undoWrites('codex', { ...m, writes: left }, false)
  assert.equal(get('.codex/config.toml'), '')
})

test('已经有同名的：用户自己的条目和技能不覆盖，确认了也不；面板以前写的可以接手', async () => {
  const own = '[mcp_servers.my-docs]\nurl = "http://mine"\n'
  const gpt =
    '[mcp_servers.gptimage]\ncommand = "node"\n[mcp_servers.gptimage.env]\nAGENT_PANEL_PLUGIN_ENTRY = "gpt-image"\n'
  // 照「手动安装」自己粘的：也带插件标记，但没有面板的说明注释，是用户的
  put('.codex/config.toml', gpt)
  assert.deepEqual(await takenServers(getCli('codex')!, ['gptimage']), ['gptimage'])
  await assert.rejects(applyWrites(input('codex'), undefined, true), /gptimage/)
  assert.equal(get('.codex/config.toml'), gpt)
  put('.codex/config.toml', `${own}\n${MOUNT_MARK}\n${gpt}`)
  put('.claude.json', '{"mcpServers":{"my-docs":{"command":"x"}}}')
  const names = ['my-docs', 'gptimage', 'other']
  assert.deepEqual(await takenServers(getCli('codex')!, names), ['my-docs'])
  assert.deepEqual(await takenServers(getCli('claude')!, names), ['my-docs'])
  const before = snap()
  for (const force of [false, true])
    await assert.rejects(applyWrites(input('codex', { servers: [REMOTE] }), undefined, force), /my-docs/)
  assert.deepEqual(snap(), before)
  const m = mount(await applyWrites(input('codex'), undefined, true))
  assert.deepEqual(await takenServers(getCli('codex')!, names, m), ['my-docs'])
  await undoWrites('codex', m, false)
  assert.equal(get('.codex/config.toml'), own)
  // 技能目录里用户自己有一个叫 agent-panel 的
  put('.agents/skills/agent-panel/SKILL.md', '我的')
  await assert.rejects(applyWrites(input('codex'), undefined, true), /已经有别的东西/)
  assert.equal(get('.agents/skills/agent-panel/SKILL.md'), '我的')
})

test('账本丢了、别的数据目录写的：看得出来，确认后照标记撤干净或接手', async () => {
  put('.claude/settings.json', '{\n  "model": "opus"\n}\n')
  put('.codex/config.toml', 'model = "gpt-5"\n')
  const before = snap()
  const none = mount({ writes: [], created: [] })
  for (const cli of ['claude', 'codex']) {
    assert.deepEqual(await codes(cli, none), [])
    await applyWrites(input(cli, { data: at('data/other'), guards: true }), undefined, false)
    const found = await codes(cli, none)
    assert.ok(found.length >= 3 && found.every((c) => c === 'extra'), `${cli} ${found}`)
    await assert.rejects(applyWrites(input(cli), undefined, false), /被改过/)
    // 接手：换成指向这边的；那边勾了、这边没勾的工具不能留着，它的凭据已经没人管了
    const m = mount(await applyWrites(input(cli, { servers: [], guards: true }), undefined, true))
    assert.deepEqual(await codes(cli, m), cli === 'codex' ? ['untrusted'] : [])
    assert.doesNotMatch(JSON.stringify(snap()), /data\/other|gptimage/)
    await undoWrites(cli, none, true)
    assert.deepEqual(await codes(cli, none), [])
  }
  rmSync(at('.claude/CLAUDE.md'), { force: true }) // 不知道是不是面板新建的，空文件留着
  rmSync(at('.codex/AGENTS.md'), { force: true })
  rmSync(at('.agents'), { recursive: true, force: true })
  assert.deepEqual(snap(), before)
})

test('指过去的东西没了、约定被顶替、那一处被删了：各是各的问题', async () => {
  const m = mount(await applyWrites(input('codex'), undefined, false))
  put('.codex/AGENTS.override.md', '# 顶替')
  rmSync(at('data/mount/codex'), { recursive: true })
  rmSync(at('.codex/config.toml'))
  assert.deepEqual((await codes('codex', m)).sort(), ['missing', 'overridden', 'target', 'target'])
})

test('建不了链接时复制一份：认得出是面板的，内容跟着更新，撤掉整份删掉', async () => {
  const target = input('codex').dir + '/skills'
  const file = at('.agents/skills/agent-panel')
  mkdirSync(path.dirname(file), { recursive: true })
  const deny = () => Promise.reject(Object.assign(new Error('no link'), { code: 'EPERM' }))
  assert.equal(await makeLink(file, target, deny as never), 'copy')
  assert.equal(get('.agents/skills/agent-panel/gpt-image/SKILL.md'), 'x')
  assert.equal(await linkState(file, target), 'ok')
  writeFileSync(`${target}/gpt-image/SKILL.md`, 'y')
  mkdirSync(`${target}/b`)
  writeFileSync(`${target}/b/SKILL.md`, 'b')
  // 账上记着是复制的：再写一次就跟着更新
  const prev = mount({ writes: [{ kind: 'link', file, target, mode: 'copy' }], created: [] })
  const m = mount(await applyWrites(input('codex', { servers: [], rules: false }), prev, false))
  assert.deepEqual(m.writes, [{ kind: 'link', file, target, mode: 'copy' }])
  assert.equal(get('.agents/skills/agent-panel/b/SKILL.md'), 'b')
  rmSync(`${target}/b`, { recursive: true })
  await syncCopy(file, target)
  assert.ok(!existsSync(at('.agents/skills/agent-panel/b')))
  await undoWrites('codex', m, false)
  assert.ok(!existsSync(file) && existsSync(`${target}/gpt-image/SKILL.md`), '只删复制的那份')
  // 位置上换成了用户自己的东西：不碰
  put('.agents/skills/agent-panel/SKILL.md', '我的')
  assert.equal(await linkTarget(file), undefined)
  assert.deepEqual(await undoWrites('codex', m, true), { left: [] })
  assert.equal(get('.agents/skills/agent-panel/SKILL.md'), '我的')
})

test(
  '配置是软链接、权限不一样：写到它指着的那份，链接和权限都不变；写的文件都记进外写的账',
  { skip: process.platform === 'win32' },
  async () => {
    put('dotfiles/settings.json', '{\n  "a": 1\n}\n')
    chmodSync(at('dotfiles/settings.json'), 0o664)
    mkdirSync(at('.claude'))
    symlinkSync(at('dotfiles/settings.json'), at('.claude/settings.json'))
    const m = mount(await applyWrites(input('claude'), undefined, false))
    assert.ok(lstatSync(at('.claude/settings.json')).isSymbolicLink())
    assert.match(get('dotfiles/settings.json'), /enabledPlugins/)
    assert.equal(statSync(at('dotfiles/settings.json')).mode & 0o777, 0o664)
    await undoWrites('claude', m, false)
    assert.equal(get('dotfiles/settings.json'), '{\n  "a": 1\n}\n')
    const ledger = await readOutsideLedger()
    assert.equal(ledger[at('.claude/settings.json')]?.what, 'mount')
  },
)

test('页面上「会写哪几处」和真写的一一对应', async () => {
  for (const cli of ['claude', 'codex', 'pi']) {
    const a = input(cli, { skills: ['gpt-image'] })
    const views = await plannedWrites(a)
    const m = await applyWrites(a, undefined, false)
    assert.deepEqual(
      views.map((v) => [v.kind, v.file]),
      m.writes.map((w) => [w.kind, w.file]),
    )
    assert.ok(views.every((v) => v.text))
    await undoWrites(cli, mount(m), false)
  }
  assert.deepEqual(Object.keys(snap()), [])
})
