/**
 * 自动保护的 P4 签出在真的 p4d 上跑一遍（server/vcs/fixtures/real-p4.ts）：面板开着时走接口那条路，没开时钩子程序自己签。
 * 本机没有 p4d 时跳过并写明原因——那不是测过了。运行：npm run test:p4（没有 p4d 时加 -- --install）
 */
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test, { after, before } from 'node:test'

const data = mkdtempSync(path.join(tmpdir(), 'ap-hook-p4-'))
process.on('exit', () => rmSync(data, { recursive: true, force: true }))
process.env.AGENT_PANEL_DATA = data
const { getCli } = await import('../../../shared/clis.ts')
const { Project } = await import('../../../shared/schema.ts')
const { noP4, startP4Sample } = await import('../../vcs/fixtures/real-p4.ts')
const { setExternalDeps } = await import('../deps.ts')
const { ensureKey } = await import('../keys.ts')
const { answerExternalHook } = await import('./index.ts')
const { hookScript } = await import('./source.ts')

const skip = noP4
let s: Awaited<ReturnType<typeof startP4Sample>>
before(async () => {
  if (noP4) return
  // 本机自己的 P4 设置去掉，绝不能连到真的服务器上
  for (const k of Object.keys(process.env)) if (/^P4/i.test(k)) delete process.env[k]
  s = await startP4Sample()
  Object.assign(process.env, s.p4.env)
})
after(() => s?.p4.stop())

let calls = 0
const claude = (event: string, cwd: string, tool: string, input: object) => ({
  session_id: 's1',
  cwd,
  hook_event_name: event,
  tool_name: tool,
  tool_input: input,
  tool_use_id: `c${event === 'PreToolUse' ? ++calls : calls}`,
})
const said = (r: any) => String(r.hookSpecificOutput?.additionalContext ?? '')

test('面板开着：在子目录里开的会话，补丁、绝对路径、rm 上一级的文件都登记进 P4', { skip }, async () => {
  const { me, project } = s
  const root = Project.parse({ id: 'p1', name: '游戏', path: project, createdAt: '', updatedAt: '' })
  setExternalDeps({ projects: async () => [root], agents: async () => [], version: '1' })
  const cwd = me.at('Game/Script')
  const checked = async () => new Set(['hook:p4-open'])
  const ask = (cli: string, event: 'tool.before' | 'tool.after', native: object) =>
    answerExternalHook({ cli, cliName: cli }, { event, cwd, native }, { checked })

  const odd = '../Config/配置@2x#1%.txt'
  const body = `*** Begin Patch\n*** Update File: ${odd}\n@@\n-血量=100\n+血量=90\n*** End Patch`
  await ask('codex', 'tool.before', claude('PreToolUse', cwd, 'apply_patch', { command: body }))
  const edit = { file_path: me.at('Game/Source/Hero.cpp'), old_string: 'a', new_string: 'b' }
  assert.match(said(await ask('claude', 'tool.before', claude('PreToolUse', cwd, 'Edit', edit))), /已自动 p4 edit/)
  const rm = { command: 'rm -f ../Source/Hero.h' }
  await ask('claude', 'tool.before', claude('PreToolUse', cwd, 'Bash', rm))
  rmSync(me.at('Game/Source/Hero.h'))
  assert.match(said(await ask('claude', 'tool.after', claude('PostToolUse', cwd, 'Bash', rm))), /删除 Source\/Hero\.h/)
  assert.deepEqual(me.opened(), {
    'Game/Config/配置@2x#1%.txt': 'edit',
    'Game/Source/Hero.cpp': 'edit',
    'Game/Source/Hero.h': 'delete',
  })
  me.p4(['revert', '-w', '//...'])

  // 它要签进自己的 changelist：抢在前面签进 default，它那条就会报 can't change from default change
  const change = /Change (\d+) created/.exec(me.must(['change', '-i'], 'Change: new\n\nDescription:\n\t我的\n'))![1]
  const own = { command: `p4 edit -c ${change} Source/Hero.cpp && cp Content/Hero.uasset /tmp/x.uasset` }
  await ask('claude', 'tool.before', claude('PreToolUse', project, 'Bash', own))
  assert.deepEqual(me.opened(), {}, '自己签出的、只是复制的来源都不动')
  me.must(['edit', '-c', change, edit.file_path])
  assert.deepEqual(await ask('claude', 'tool.before', claude('PreToolUse', cwd, 'Edit', edit)), {})
  const over = { command: 'cd Source && cp /tmp/gen.h Hero.h' }
  assert.match(said(await ask('claude', 'tool.before', claude('PreToolUse', project, 'Bash', over))), /Source\/Hero\.h/)
  assert.deepEqual(me.opened(), { 'Game/Source/Hero.cpp': `edit@${change}`, 'Game/Source/Hero.h': 'edit' })
  me.p4(['revert', '-w', '//...'])
  me.p4(['change', '-d', change])
})

test('面板没开：钩子程序自己签出；别人独占着的拦下；服务器连不上放行', { skip }, async () => {
  const { p4, me, mate, project } = s
  await ensureKey(getCli('claude')!, ['p4-open'])
  writeFileSync(path.join(data, 'mount/hook.mjs'), await hookScript())
  const projects = [{ id: 'p1', name: '游戏', root: project, p4: true }]
  writeFileSync(path.join(data, 'mount/projects.json'), JSON.stringify({ v: 1, projects }))
  const cwd = me.at('Game/Script')
  const run = async (rel: string) => {
    const args = [path.join(data, 'mount/hook.mjs'), '--agent', 'claude', '--event', 'tool.before']
    const child = spawn(process.execPath, args, { cwd, env: process.env })
    let out = ''
    child.stdout.on('data', (d) => (out += d))
    child.stdin.end(JSON.stringify(claude('PreToolUse', cwd, 'Edit', { file_path: me.at(rel) })))
    assert.equal(await new Promise((r) => child.on('close', r)), 0)
    return out ? JSON.parse(out) : {}
  }
  const odd = 'Game/Config/配置@2x#1%.txt'
  assert.match(said(await run(odd)), /已经直接 p4 edit 进 default changelist：Config\/配置@2x#1%\.txt/)
  assert.deepEqual(await run(odd), {}, '签出以后是可写的，不再管')
  assert.deepEqual(me.opened(), { [odd]: 'edit' })

  const lock = 'Game/Content/Hero.uasset'
  me.must(['edit', '-t', 'binary+l', me.at(lock)])
  me.must(['submit', '-d', '只能一个人签出', me.at(lock)])
  mate.p4(['sync', '-q'])
  mate.must(['edit', mate.at(lock)])
  const { permissionDecision, permissionDecisionReason } = (await run(lock)).hookSpecificOutput
  assert.equal(permissionDecision, 'deny')
  assert.match(permissionDecisionReason, /Hero\.uasset 没签出：.*exclusive file already opened/)

  await p4.down()
  const r = await run('Game/Source/Hero.cpp')
  assert.equal(r.hookSpecificOutput.permissionDecision, undefined)
  assert.match(said(r), /服务器连不上/)
})
