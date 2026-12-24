/**
 * 端到端测试分片：面板外的 Agent 用面板的工具（ADR 0114）。整条路都是真的：真服务端、挂载写进配置的那条命令、
 * 真的 mount/bridge.mjs，这里当一回 CLI（./outside-cli.mjs）。
 * 挂上能列出、调到；要问的在它自己的窗口里问，拒绝、弹不出来、到点都没执行；做得久的先回编号再取；
 * 权限表改了马上生效；面板关了、重启了同一个会话接着用；卸下后凭据马上作废。
 *
 * 不用 harness：这里要停掉服务、再用同一个数据目录起来，harness 把服务退出当成失败。
 */
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { openOutsideCli } from './outside-cli.mjs'
import { readLog } from './read-log.mjs'
import { startServer } from './spawn-server.mjs'

const root = path.resolve(import.meta.dirname, '../..')
const tmp = mkdtempSync(path.join(tmpdir(), 'agent-panel-external-'))
const at = (name) => path.join(tmp, name)
const homeDir = at('home')
const dataDir = at('data')
const ran = at('ran.jsonl')
for (const d of ['home', 'data', 'app/dist', 'project/src', 'elsewhere']) mkdirSync(at(d), { recursive: true })

/** 一次调用等多久先回编号、弹窗等多久：正式的是 45 秒、100 秒 */
const CAP_MS = 2000
const ASK_MS = 3000

// 「回到上一个版本」要用的：装好的程序和上一个版本各一份。换完文件它会真的重启，和更新走同一条路
const put = (file, text) => {
  mkdirSync(path.dirname(at(file)), { recursive: true })
  writeFileSync(at(file), text)
}
for (const [dir, v] of [
  ['app', 'new'],
  ['data/cache/updates/previous', 'old'],
]) {
  put(`${dir}/server.mjs`, `// ${v}\n`)
  put(`${dir}/dist/index.html`, v)
}
put('data/cache/updates/previous/version.txt', '0.11.4')

// ---- 假插件：每种声明一个工具，跑过什么记在文件里 ----
const TOOLS = ['demo_echo', 'demo_run', 'demo_slow', 'demo_push']
put(
  'demo/plugin.json',
  JSON.stringify({
    id: 'demo',
    name: '示例插件',
    version: '1.0.0',
    api: 8,
    server: 'server.mjs',
    mcpServers: ['demo'],
    toolNames: Object.fromEntries(TOOLS.map((n) => [n, n])),
    mount: {
      tools: [
        { id: 'main', label: '示例工具', via: 'entry', recommend: true, category: 'common', tools: TOOLS },
        { id: 'more', label: '另一组', via: 'entry', category: 'common', tools: ['demo_other'] },
      ],
      perms: [
        { id: 'read', label: '看东西', default: 'allow', groups: ['main'] },
        { id: 'run', label: '跑命令', default: 'ask', groups: ['main'] },
      ],
    },
  }),
)
put(
  'demo/server.mjs',
  `import { appendFileSync } from 'node:fs'
const say = (text) => ({ content: [{ type: 'text', text }] })
const note = (x) => appendFileSync(${JSON.stringify(ran)}, JSON.stringify(x) + '\\n')
const tool = (name, external, call) => ({
  name,
  description: name,
  inputSchema: { type: 'object', properties: { text: { type: 'string' }, ms: { type: 'number' } } },
  guide: { title: name, summary: name, useWhen: '测试' },
  ...(external && { external }),
  call: async (args, ctx) => (note({ name, args, task: ctx.taskId, origin: ctx.origin }), call(args, ctx)),
})
const wait = (ms, signal) => new Promise((done) => {
  const t = setTimeout(done, ms)
  signal.addEventListener('abort', () => (clearTimeout(t), done()))
})
const tools = () => [
  tool('demo_echo', { needs: ['project'], perm: 'read' }, async (a) => say('收到 ' + JSON.stringify(a))),
  tool('demo_run', { needs: ['project'], perm: 'run', ask: (a) => '跑命令：' + a.text }, async (a) => say('跑了 ' + a.text)),
  tool('demo_slow', { perm: 'read' }, async (a, ctx) => {
    await wait(a.ms, ctx.signal)
    note({ name: 'demo_slow', end: ctx.signal.aborted ? '停了' : '做完' })
    return say('慢的做完了 ' + a.text)
  }),
  // 没写 external 的、没勾的那一组：外面看不到，硬调也不行
  tool('demo_push', undefined, async () => say('不该跑到')),
  tool('demo_other', { perm: 'read' }, async () => say('不该跑到')),
]
export default () => ({
  tools: () => ({ servers: [{ name: 'demo', summary: '示例', tools }], hint: 'DEMO_HINT 示例插件的用法' }),
  catalog: () => ({ servers: [{ name: 'demo', summary: '示例', tools }] }),
})
`,
)
/** 工具真的跑过几次 */
const runs = (name) => (existsSync(ran) ? readLog(ran) : []).filter((x) => x.name === name)

const cleanups = []
process.on('exit', () => {
  for (const fn of cleanups.reverse()) fn()
  rmSync(tmp, { recursive: true, force: true, maxRetries: 5 })
})
const step = (name) => console.log(`✓ ${name}`)
const entryFile = path.join(dataDir, 'mount/entry.json')
const until = async (ok, label, ms = 15_000) => {
  for (const end = Date.now() + ms; !(await ok()); await new Promise((r) => setTimeout(r, 30)))
    if (Date.now() > end) throw new Error(`等待超时：${label}`)
}

async function start() {
  const s = await startServer({
    root,
    shardName: 'external',
    env: {
      AGENT_PANEL_DATA: dataDir,
      AGENT_PANEL_APP_DIR: at('app'),
      AGENT_PANEL_VERSION: '0.11.5',
      AGENT_PANEL_RELEASES_URL: 'http://127.0.0.1:9/releases',
      AGENT_PANEL_NPM: path.join(root, 'scripts/fake-cli/fake-npm.mjs'),
      AGENT_PANEL_OUTSIDE_CAP_MS: String(CAP_MS),
      AGENT_PANEL_OUTSIDE_ASK_MS: String(ASK_MS),
      // 像系统服务、托盘程序那样起：要重启时以退出码 75 退出，由起它的人再起一次
      AGENT_PANEL_SUPERVISED: '1',
      HOME: homeDir,
      USERPROFILE: homeDir,
      CLAUDE_CONFIG_DIR: '',
      CODEX_HOME: '',
      LANG: 'zh_CN.UTF-8',
    },
  })
  cleanups.push(() => s.stop())
  const exited = new Promise((r) => s.child.once('exit', r))
  const fetchJson = async (method, url, body, headers = {}) => {
    const r = await fetch(s.baseUrl + url, {
      method,
      headers: { 'content-type': 'application/json', ...headers },
      body: body && JSON.stringify(body),
    })
    return { status: r.status, json: await r.json() }
  }
  const call = async (method, url, body, headers) => {
    const { status, json } = await fetchJson(method, url, body, headers)
    assert.ok(status < 300, `${method} ${url} -> ${status} ${JSON.stringify(json)}`)
    return json
  }
  // 插件都跑起来以后才写：之前接进来的调用会找不到插件的工具
  await until(() => existsSync(entryFile) && !JSON.parse(readFileSync(entryFile, 'utf8')).restarting, 'entry.json')
  return { ...s, call, fetchJson, exited, origin: { origin: `http://127.0.0.1:${s.port}` } }
}

let s = await start()
const open = (cli, cwd = at('project/src')) =>
  openOutsideCli(cli, { dataDir, homeDir, cwd, onExit: (fn) => cleanups.push(fn) })

// ---- 挂上 ----
const [{ id: workflowId }] = await s.call('GET', '/workflows')
await s.call('POST', '/projects', { name: '示例项目', path: at('project'), workflowId })
const { token } = await s.call('POST', '/plugins/install/dir', { dir: at('demo') })
await s.call('POST', '/plugins/install/confirm', { token })
await s.call('POST', '/mounts/mount', { cli: 'claude' })
await s.call('POST', '/mounts/mount', { cli: 'codex' })
const keyFile = (cli) => path.join(dataDir, `mount/keys/${cli}.json`)
assert.equal(statSync(keyFile('codex')).mode & 0o777, 0o600, '凭据只有自己能读')
const old = JSON.parse(readFileSync(keyFile('codex'), 'utf8'))
for (const f of ['.codex/config.toml', '.codex/AGENTS.md', '.claude/settings.json'])
  assert.ok(!readFileSync(path.join(homeDir, f), 'utf8').includes(old.key), `${f} 里不能有凭据`)

const claude = await open('claude')
let codex = await open('codex')
for (const c of [claude, codex]) {
  const names = await c.names()
  for (const n of ['knowledge_lookup', 'knowledge_record', 'custom_tool', 'demo_echo', 'demo_run', 'panel_job'])
    assert.ok(names.includes(n), `应该列出 ${n}：${names}`)
  // 没写 external 的、没勾的、这个项目用不上的（不是 P4 工作区）
  for (const n of ['demo_push', 'demo_other', 'p4_split_changelists'])
    assert.ok(!names.includes(n), `不该列出 ${n}：${names}`)
}
assert.match(codex.hint, /panel_job[\s\S]*DEMO_HINT/)
step('挂到 Claude Code 和 Codex：照配置里那条命令拉起来，只列出勾了的、对外开放的、这个项目用得上的')

// ---- 直接做的 ----
assert.equal((await claude.call('demo_echo', { text: '你好' })).text, '收到 {"text":"你好"}')
const [echo] = runs('demo_echo')
assert.deepEqual([echo.task, echo.origin.cliName], [`ext-claude-${claude.session}`, 'Claude Code'])
await codex.call('knowledge_record', {
  kind: 'lesson',
  title: '改 src 下的表先跑检查',
  rule: '改 src 目录里的配置表之前先跑一遍检查脚本，不然导出会失败',
  paths: ['src/**'],
})
const found = await codex.call('knowledge_lookup', { files: ['src/items.csv'] })
assert.match(found.text, /改 src 下的表先跑检查/)
assert.doesNotMatch((await claude.call('knowledge_lookup', { files: ['src/items.csv'] })).text, /改 src 下的表/)
for (const n of ['demo_push', 'demo_other']) {
  const no = await codex.call(n)
  assert.ok(no.isError && /没有对外开放/.test(no.text), no.text)
}
assert.match((await codex.call('demo_other')).text, /勾上「另一组」/)
assert.deepEqual([runs('demo_push').length, runs('demo_other').length], [0, 0])
// 不在哪个项目里：说清楚，不能随便挑一个项目动手
const lost = await open('codex', at('elsewhere'))
const where = await lost.call('demo_echo', { text: 'x' })
assert.ok(where.isError, where.text)
assert.equal((await lost.call('demo_echo', { text: 'x', project: '示例项目' })).text, '收到 {"text":"x"}')
lost.close()
step('直接做的：插件工具调得到；教训记下来只在这次会话里查得到；没开放的硬调也不行；不在项目里的要点名项目')

// ---- 要问的：在它自己的窗口里问 ----
const no = await claude.call('demo_run', { text: '清空' }, 'decline')
assert.ok(no.isError && /用户没有同意/.test(no.text), no.text)
assert.match(no.asked[0], /跑命令：清空\n项目：示例项目/)
const cannot = await claude.call('demo_run', { text: '清空' }, 'cancel')
assert.ok(cannot.isError && /弹不出确认窗口[\s\S]*「跑命令」改成直接做/.test(cannot.text), cannot.text)
const auto = await codex.call('demo_run', { text: '清空' }, 'auto')
assert.ok(auto.isError && /弹不出确认窗口/.test(auto.text), auto.text)
const late = await codex.call('demo_run', { text: '清空' }, 'none')
assert.ok(late.isError && /等了 3 秒用户没有确认/.test(late.text), late.text)
const stale = codex.windows.at(-1)
assert.ok(stale.closed, '到点要叫 CLI 把窗口收掉')
codex.reply(stale.id, 'accept') // 窗口还留在屏幕上，用户这时才点（Codex 不会马上收）
assert.equal(runs('demo_run').length, 0, '没同意的一次都没跑')
const yes = await codex.call('demo_run', { text: '导表' })
assert.deepEqual([yes.text, yes.asked.length], ['跑了 导表', 1])
assert.equal(runs('demo_run').length, 1, '迟到的那次同意不算数')
step('要问的：拒绝、弹不出来、到点都没执行，说的下一步不一样；到点以后再点也不算；同意了才跑')

// ---- 做得久的 ----
const from = Date.now()
const first = await codex.call('demo_slow', { text: '甲', ms: 3500 })
assert.ok(Date.now() - from < CAP_MS + 1200, `${Date.now() - from} 毫秒才回`)
const id = /\bx_\w+/.exec(first.text)?.[0]
assert.ok(id && !first.isError, first.text)
assert.match((await codex.call('panel_job', { action: 'list' })).text, new RegExp(id))
assert.match((await claude.call('panel_job', { id })).text, /没有这个编号/, '别的会话取不到')
assert.equal((await codex.call('panel_job', { id })).text, '慢的做完了 甲')
// 用户按了 Esc：作业一起停
const esc = codex.begin('demo_slow', { text: '乙', ms: 20_000 })
await until(() => runs('demo_slow').some((x) => x.args?.text === '乙'), '慢的开始跑')
esc.cancel()
await until(() => runs('demo_slow').at(-1).end === '停了', '按 Esc 以后停下')
step('做得久的：先回编号，panel_job 接着等拿到结果；按 Esc 作业一起停')

// ---- 「外面能做什么」 ----
const setPerm = (level, headers = s.origin) => s.fetchJson('PUT', '/mounts/perms', { id: 'demo.run', level }, headers)
assert.equal((await setPerm('allow', {})).status, 403, '不是面板页面发来的不收')
assert.equal((await setPerm('allow')).status, 200)
assert.deepEqual((await claude.call('demo_run', { text: '不用问' })).asked, [])
await setPerm('deny')
const deny = await claude.call('demo_run', { text: '不许了' })
assert.ok(deny.isError && !deny.asked.length && /「跑命令」在面板里设成了不许/.test(deny.text), deny.text)
await claude.until((m) => m.method === 'notifications/tools/list_changed', '清单变了的通知')
await setPerm(null)
step('权限表：只收面板页面改的；改成直接做就不问，改成不许马上拦住')

// ---- 面板关了、重启了 ----
s.stop()
await s.exited
assert.ok(!existsSync(entryFile), '正常退出删掉 entry.json')
assert.match((await codex.call('demo_echo', { text: '1' })).text, /面板没开/)
assert.ok((await codex.names()).includes('demo_echo'), '没开时列上次的清单：Codex 一个会话只要一次')
s = await start()
assert.equal((await codex.call('demo_echo', { text: '2' })).text, '收到 {"text":"2"}')
// 更新、退回版本：重启的那几秒里来的调用等它回来，不说「没开」
assert.deepEqual(await s.call('POST', '/app/rollback', {}), { version: '0.11.4' })
await until(() => JSON.parse(readFileSync(entryFile, 'utf8')).restarting, '写上正在重启')
const waiting = codex.call('demo_echo', { text: '3' })
assert.equal(await s.exited, 75, '退出码 75：叫起它的人再起一次')
s = await start()
assert.equal((await waiting).text, '收到 {"text":"3"}')
assert.equal(runs('demo_echo').filter((x) => x.args.text === '3').length, 1)
step('面板关了说清楚、照样列得出工具；打开后同一个会话接着用；重启时来的调用等它回来，只做一遍')

// ---- 卸下 ----
await s.call('POST', '/mounts/unmount', { cli: 'codex' })
assert.ok(!existsSync(keyFile('codex')) && existsSync(keyFile('claude')))
assert.match((await codex.call('demo_echo', { text: '4' })).text, /已经卸下/)
assert.equal(runs('demo_echo').filter((x) => x.args.text === '4').length, 0)
assert.equal((await claude.call('demo_echo', { text: '5' })).isError, false, '没卸的那家照常用')
// 拿着旧凭据直接找上门也不认
const direct = await s.fetchJson(
  'POST',
  '/external/mcp',
  { jsonrpc: '2.0', id: 1, method: 'initialize', params: {} },
  { authorization: `Bearer ${old.id}.${old.key}` },
)
assert.equal(direct.status, 401, JSON.stringify(direct.json))
step('卸下 Codex：凭据马上作废，Claude Code 不受影响')

s.stop()
await s.exited
console.log('[external] 全部通过')
process.exit(0)
