/**
 * 端到端测试分片：外面的 Agent 改文件时的自动保护（ADR 0115）。整条路都是真的：真服务端、挂载写进配置的那条命令、
 * 真的 mount/hook.mjs、真的 p4d；这里当一回 Claude Code / Codex（./outside-hooks.mjs）。
 * 面板开着：改之前签出、改完检查的报错推回去、结束前最多拦一次、这次会话记的教训带上；取消勾选不动它们的配置。
 * 面板关了：自己做最基本的签出，P4 不让才拦；卸下以后还开着的会话不受影响。
 *
 * 不用 harness：这里要停掉服务、再用同一个数据目录起来，harness 把服务退出当成失败。本机没有 p4d 时整片跳过
 */
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { noP4, startP4Sample } from '../../server/vcs/fixtures/real-p4.ts'
import { skipShard } from './harness.mjs'
import { openOutsideCli } from './outside-cli.mjs'
import { openHooks } from './outside-hooks.mjs'
import { startServer } from './spawn-server.mjs'

if (noP4) skipShard('面板外的自动保护', noP4)
const root = path.resolve(import.meta.dirname, '../..')
const tmp = mkdtempSync(path.join(tmpdir(), 'agent-panel-guards-'))
const homeDir = path.join(tmp, 'home')
const dataDir = path.join(tmp, 'data')
for (const d of [homeDir, dataDir]) mkdirSync(d)
const mount = path.join(dataDir, 'mount')
const cleanups = []
process.on('exit', () => {
  for (const fn of cleanups.reverse()) fn()
  try {
    rmSync(tmp, { recursive: true, force: true, maxRetries: 5 })
  } catch {
    // 这里抛错的话，排在后面的收尾（起 p4d 的那边关掉它）就不跑了，失败一次留下一个 p4d
  }
})
const step = (name) => console.log(`✓ ${name}`)
const until = async (ok, label, ms = 15_000) => {
  for (const end = Date.now() + ms; !(await ok()); await new Promise((r) => setTimeout(r, 30)))
    if (Date.now() > end) throw new Error(`等待超时：${label}`)
}

// 本机自己的 P4 设置不能带进来：只连这里起的
for (const k of Object.keys(process.env)) if (/^P4/i.test(k)) delete process.env[k]
const { p4, me, mate, project: projectDir } = await startP4Sample()
const { PATH, P4CONFIG, P4ENVIRO, P4TICKETS } = p4.env
const p4Env = { PATH, P4CONFIG, P4ENVIRO, P4TICKETS }

async function start() {
  const s = await startServer({
    root,
    shardName: 'outside-guards',
    env: {
      ...p4Env,
      AGENT_PANEL_DATA: dataDir,
      AGENT_PANEL_RELEASES_URL: 'http://127.0.0.1:9/releases',
      AGENT_PANEL_NPM: path.join(root, 'scripts/fake-cli/fake-npm.mjs'),
      HOME: homeDir,
      USERPROFILE: homeDir,
      CLAUDE_CONFIG_DIR: '',
      CODEX_HOME: '',
      LANG: 'zh_CN.UTF-8',
    },
  })
  // 中途失败时直接结束：好好关的话它还会往数据目录里写，下面删不干净
  cleanups.push(() => s.child.kill('SIGKILL'))
  const call = async (method, url, body) => {
    const r = await fetch(s.baseUrl + url, {
      method,
      headers: { 'content-type': 'application/json' },
      body: body && JSON.stringify(body),
    })
    const json = await r.json()
    assert.ok(r.ok, `${method} ${url} -> ${r.status} ${JSON.stringify(json)}`)
    return json
  }
  await until(() => existsSync(path.join(mount, 'entry.json')), 'entry.json')
  return { ...s, call, exited: new Promise((r) => s.child.once('exit', r)) }
}

let s = await start()
const [{ id: workflowId }] = await s.call('GET', '/workflows')
await s.call('POST', '/projects', { name: 'P4 项目', path: projectDir, workflowId })
// 查 Lua 语法的自建工具：文件里有 BAD 就报错
const checker = `import { readFileSync } from 'node:fs'
const lines = readFileSync(process.argv[2], 'utf8').split('\\n')
const at = lines.findIndex((l) => l.includes('BAD')) + 1
if (at) console.log('luac: ' + process.argv[2] + ':' + at + ': unexpected symbol near BAD')
process.exitCode = at ? 1 : 0`
await s.call('PUT', '/custom-tools', {
  scope: 'global',
  tool: {
    id: 'lua-check',
    name: 'Lua 检查',
    run: { command: 'node {{script}} {{file}}', script: { ext: 'mjs', text: checker } },
    params: [{ name: 'file', type: 'path', required: true }],
    effect: 'read',
    output: { errorPattern: '^luac: (?<file>[^:]+):(?<line>\\d+): (?<msg>.*)$' },
    role: { kind: 'verify', paths: ['**/*.lua'] },
  },
})
for (const cli of ['claude', 'codex']) await s.call('POST', '/mounts/mount', { cli })

// 会话开在项目的子目录里：相对路径从这里算，管的范围还是整个项目
const cwd = me.at('Game/Script')
const open = (cli, session, env) => openHooks(cli, { dataDir, homeDir, cwd, session, env: { ...p4Env, ...env } })
const claude = open('claude', 's-claude')
const codex = open('codex', 's-codex')
/** 两家改文件的写法；write 是真的写：没签出的只读文件写不动，会抛错 */
const edit = (rel) => ({ name: 'Edit', input: { file_path: me.at(rel), old_string: 'a', new_string: 'b' } })
const patch = (rel, how = 'Update') => ({
  name: 'apply_patch',
  input: { command: `*** Begin Patch\n*** ${how} File: ${path.relative(cwd, me.at(rel))}\n@@\n-a\n+b\n*** End Patch` },
})
const bash = (command) => ({ name: 'Bash', input: { command } })
const write = (rel, text) => () => me.write(rel, text)

// ---- 面板开着：改之前签出 ----
const cpp = 'Game/Source/Hero.cpp'
const odd = 'Game/Config/配置@2x#1%.txt'
assert.match((await claude.use(edit(cpp), write(cpp, 'int Hp = 1;\n'))).said, /已自动 p4 edit.*Source\/Hero\.cpp/)
assert.match((await codex.use(patch(odd), write(odd, '血量=90\n'))).said, /已自动 p4 edit.*配置@2x#1%\.txt/)
const fresh = 'Game/Script/fresh.lua'
await claude.use({ name: 'Write', input: { file_path: me.at(fresh), content: '' } }, write(fresh, 'return 1\n'))
assert.deepEqual(me.opened(), { [cpp]: 'edit', [odd]: 'edit', [fresh]: 'add' })
assert.equal((await claude.fire('PreToolUse', { tool: { name: 'Read', input: {} } })).ran, 0, '读文件不起钩子')
step('面板开着：两家在子目录里改上一级的只读文件，先签出再写；新文件登记添加；读文件不触发')

// ---- 改完检查 ----
const lua = 'Game/Script/main.lua'
await claude.stop()
const [bad, good] = [write(lua, 'local M = {}\nBAD\n'), write(lua, 'return {}\n')]
await claude.use(edit(lua), bad)
assert.match((await claude.use(bash('ls'))).said, /main\.lua:2[\s\S]*unexpected symbol near BAD/, '去做别的事时推回来')
await claude.use(edit(lua), bad)
const { out: stopped } = await claude.stop()
assert.equal(stopped.decision, 'block')
assert.match(stopped.reason, /main\.lua:2/)
await claude.use(edit(lua), bad)
assert.equal((await claude.stop(true)).out, undefined, '拦过一次就让它停')
await claude.use(edit(lua), bad)
assert.equal((await codex.stop()).out, undefined, '别的会话改坏的不拦它')
await claude.use(edit(lua), good)
assert.equal((await claude.stop()).out, undefined, '改好了不拦')
step('改完检查：自建工具的报错在下一次调用时推回来；没来得及推的结束前拦一次，不拦第二次')

// ---- 教训：和调面板工具时认成同一个会话 ----
const tools = await openOutsideCli('codex', {
  ...{ dataDir, homeDir, cwd, session: 's-codex' },
  onExit: (fn) => cleanups.push(fn),
})
await tools.call('knowledge_record', {
  kind: 'lesson',
  title: '改头文件要连着改导出宏',
  rule: '改 Source 下的头文件时一起核对导出宏，漏了链接会失败',
  paths: ['Source/**/*.h'],
})
tools.close()
const head = 'Game/Source/Hero.h'
assert.match((await codex.use(patch(head), write(head, '#pragma once\n'))).said, /改头文件要连着改导出宏/)
assert.doesNotMatch((await claude.use(edit(head))).said, /导出宏/, '还没确认的教训只在记它的会话里带')
step('教训提醒：这次会话里刚记的，改到对得上的文件时带上')

// ---- 勾选、面板自己起的会话 ----
const config = () => readFileSync(path.join(homeDir, '.codex/config.toml'), 'utf8')
const had = config()
await s.call('PUT', '/mounts/picks', { cli: 'codex', set: { 'hook:verify': false } })
assert.equal(config(), had, '取消一个保护不改 Codex 的配置，不用重新信任')
await codex.use(patch(lua), bad)
assert.equal((await codex.stop()).out, undefined, '取消以后马上不查了')
const inPanel = open('claude', 's-panel', { AGENT_PANEL_RUN: '1' })
const win = 'Game/Source/Win.cpp'
assert.equal((await inPanel.fire('PreToolUse', { tool: edit(win) })).out, undefined)
assert.equal(me.opened()[win], undefined, '面板启动的会话有自己的一套，这里不管')
step('取消一个保护马上生效、不动 Codex 的配置；面板自己起的会话里直接退出')

// ---- 面板没开 ----
const lock = 'Game/Content/Hero.uasset'
me.must(['edit', '-t', 'binary+l', me.at(lock)])
me.must(['submit', '-d', '只能一个人签出', me.at(lock)])
mate.p4(['sync', '-q'])
mate.must(['edit', mate.at(lock)])
s.stop()
await s.exited
const off = await claude.use(edit(win), write(win, 'int c;\n'))
assert.match(off.said, /面板没开。已经直接 p4 edit 进 default changelist：Source\/Win\.cpp/)
assert.equal(me.opened()[win], 'edit')
const copy = 'Game/Script/main - 副本.lua'
assert.match((await codex.use(patch(copy), write(copy, 'return 2\n'))).said, /面板没开。已经直接 p4 edit/)
assert.match((await codex.use(patch('Game/Script/more.lua', 'Add'))).said, /要自己 p4 add：Script\/more\.lua/)
const denied = await claude.use(edit(lock), () => assert.fail('拦下了就不该写'))
assert.ok(denied.denied)
assert.match(
  denied.out.hookSpecificOutput.permissionDecisionReason,
  /Hero\.uasset 没签出：.*exclusive file already opened[\s\S]*去掉只读再改/,
)
assert.equal((await claude.stop()).out, undefined)
me.must(['revert', '-w', me.at(head)])
await p4.down()
const down = await claude.use(edit(head))
assert.ok(!down.denied, 'P4 连不上不能拦着用户的 Agent')
assert.match(down.said, /Hero\.h 没签出：p4 服务器连不上。告诉用户/)
assert.match(readFileSync(path.join(mount, 'hook.log'), 'utf8'), /claude tool\.before p4 edit 服务器连不上/)
await p4.up()
step('面板没开：钩子自己签出，新文件提醒自己登记，别人独占的拦下并说清怎么办；P4 连不上放行')

// ---- 面板又开了；卸下 ----
me.must(['revert', '-w', '//...'])
s = await start()
assert.match((await claude.use(edit(cpp), write(cpp, 'int Hp = 2;\n'))).said, /已自动 p4 edit.*Hero\.cpp/)
await s.call('POST', '/mounts/unmount', { cli: 'claude' })
const gone = await claude.use(edit(win))
assert.deepEqual([gone.ran, gone.out, me.opened()[win]], [1, undefined, undefined], '卸下以后开着的会话安静放行')
assert.match((await codex.use(patch(win), write(win, 'int d;\n'))).said, /已自动 p4 edit/, '没卸的那家照常')
await s.call('POST', '/mounts/unmount-all')
assert.equal((await codex.use(patch(copy))).out, undefined)
step('面板又打开后同一个会话接着用；卸下以后还开着的会话安静放行，不报错')

s.stop()
await s.exited
await p4.stop()
console.log('[outside-guards] 全部通过')
process.exit(0)
