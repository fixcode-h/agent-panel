/**
 * 自动保护（ADR 0115）：两家的原生输入各一份，核对签出、检查、教训真的做了；子目录里开的会话路径算得对；
 * 出错、超时、面板没开都放行。钩子程序用打好的 hook.mjs 起子进程跑。运行：npm run test:unit
 */
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createHmac } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test, { after } from 'node:test'

const data = mkdtempSync(path.join(tmpdir(), 'ap-hook-'))
process.on('exit', () => rmSync(data, { recursive: true, force: true }))
process.env.AGENT_PANEL_DATA = data
const { getCli } = await import('../../../shared/clis.ts')
const { Project, ProjectLesson } = await import('../../../shared/schema.ts')
const { saveTool } = await import('../../custom-tools/store.ts')
const { saveProjectLessons } = await import('../../projects/lessons.ts')
const { fakeP4Workspace, noFakeP4 } = await import('../../vcs/fixtures/fake-p4.ts')
const { setExternalDeps } = await import('../deps.ts')
const { ensureKey } = await import('../keys.ts')
const { answerExternalHook } = await import('./index.ts')
const { hookScript } = await import('./source.ts')
type HookOptions = import('./index.ts').HookOptions
type Event = import('../../../shared/external/hook.ts').GuardEvent

const ws = noFakeP4 ? undefined! : fakeP4Workspace()
const skip = noFakeP4
const root = ws?.root ?? data
const sub = path.join(root, 'Content/Script')
mkdirSync(sub, { recursive: true })
const project = Project.parse({ id: 'p1', name: '游戏', path: root, createdAt: '', updatedAt: '' })
setExternalDeps({ projects: async () => [project], agents: async () => [], version: '1' })

const NATIVE: Record<Event, string> = {
  'tool.before': 'PreToolUse',
  'tool.after': 'PostToolUse',
  'turn.beforeEnd': 'Stop',
}
let calls = 0
/** 两家真实输入的样子；调用 id 每次换一个，工具后和前一次工具前的是同一个 */
const native = (event: Event, cwd: string, more: object) => {
  if (event === 'tool.before') calls++
  return {
    session_id: 's1',
    transcript_path: '/t.jsonl',
    cwd,
    permission_mode: 'default',
    hook_event_name: NATIVE[event],
    ...(event !== 'turn.beforeEnd' && { tool_use_id: `call-${calls}` }),
    ...more,
  }
}
const claudeEdit = (file: string) => ({
  tool_name: 'Edit',
  tool_input: { file_path: file, old_string: 'a', new_string: 'b' },
})
const bash = (command: string) => ({ tool_name: 'Bash', tool_input: { command } })
const patch = (body: string) => ({
  tool_name: 'apply_patch',
  tool_input: { command: `*** Begin Patch\n${body}\n*** End Patch` },
  tool_target_is_remote: false,
})

const only = (...ids: string[]): HookOptions => ({ checked: async () => new Set(ids.map((id) => `hook:${id}`)) })
const ask = (cli: string, event: Event, more: object, o: HookOptions, cwd = sub) =>
  answerExternalHook({ cli, cliName: cli }, { event, cwd: sub, native: native(event, cwd, more) }, o)
const said = (r: any) => String(r.hookSpecificOutput?.additionalContext ?? '')

test(
  'P4 签出：子目录里开的会话改上一级的文件、补丁、rm 都签得出；提交以后再改会重新签出；远端的文件不管',
  { skip },
  async () => {
    const o = only('p4-open')
    ws.inDepot('Content/a.lua', 'Content/b.lua', 'Content/old.lua', 'Content/far.lua')
    const claude = await ask('claude', 'tool.before', claudeEdit(ws.at('Content/a.lua')), o)
    assert.equal((claude as any).hookSpecificOutput.hookEventName, 'PreToolUse')
    assert.match(said(claude), /已自动 p4 edit.*Content\/a\.lua/)
    assert.deepEqual(ws.opened(), { 'Content/a.lua': 'edit' })
    assert.deepEqual(
      await ask('claude', 'tool.before', claudeEdit(ws.at('Content/a.lua')), o),
      {},
      '签出过的不再说一遍',
    )

    await ask('codex', 'tool.before', patch('*** Update File: ../b.lua\n@@\n-old\n+new'), o)
    assert.equal(ws.opened()['Content/b.lua'], 'edit')
    const far = { ...patch('*** Update File: ../far.lua\n@@\n-old\n+new'), tool_target_is_remote: true }
    assert.deepEqual(await ask('codex', 'tool.before', far, o), {})
    assert.equal(ws.opened()['Content/far.lua'], undefined)

    // 命令跑完目录就变了：工具后还要按跑之前的目录算
    await ask('claude', 'tool.before', bash('cd .. && rm old.lua'), o)
    rmSync(ws.at('Content/old.lua'))
    assert.match(said(await ask('claude', 'tool.after', bash('cd .. && rm old.lua'), o, root)), /已登记进 P4.*old\.lua/)
    assert.equal(ws.opened()['Content/old.lua'], 'delete')

    // 用户在 P4V 里提交了：同一个会话再改要重新签出
    assert.deepEqual(await ask('claude', 'turn.beforeEnd', { stop_hook_active: false }, o), {})
    ws.patch({ opened: {} })
    assert.match(said(await ask('claude', 'tool.before', claudeEdit(ws.at('Content/a.lua')), o)), /已自动 p4 edit/)
  },
)

test('改完检查：结束前补跑，有报错拦一次、不再拦第二次；教训：要改的文件踩过坑就带上', async () => {
  await saveTool({
    scope: 'global',
    replace: true,
    draft: {
      id: 'lua-check',
      name: 'Lua 检查',
      run: {
        command: 'node {{script}} {{file}}',
        script: { ext: 'mjs', text: `console.log('luac: ' + process.argv[2] + ':42: end expected'); process.exit(1)` },
      },
      params: [{ name: 'file', type: 'path', required: true }],
      effect: 'read',
      output: { errorPattern: '^luac: (?<file>[^:]+):(?<line>\\d+): (?<msg>.*)$' },
      role: { kind: 'verify', paths: ['**/*.lua'], replaces: [] },
    },
  })
  const o = only('verify', 'lessons')
  const lesson = ProjectLesson.parse({
    id: 'l1',
    title: '背包别在 Tick 里刷新',
    rule: '用事件',
    paths: ['Content/bag.lua'],
  })
  await saveProjectLessons(project, [], [lesson])
  writeFileSync(path.join(root, 'Content/bag.lua'), 'x')

  const add = patch('*** Update File: ../bag.lua\n@@\n-x\n+y')
  assert.match(said(await ask('codex', 'tool.before', add, o)), /背包别在 Tick 里刷新/)
  const end = (again: boolean) =>
    ask('codex', 'turn.beforeEnd', { stop_hook_active: again, last_assistant_message: '改好了' }, o) as Promise<any>
  const stop = await end(false)
  assert.equal(stop.decision, 'block')
  assert.match(stop.reason, /Content\/bag\.lua:42: end expected/)
  await ask('codex', 'tool.before', add, o)
  assert.deepEqual(await end(true), {}, '已经拦过一次，改不好也让它停')
  // 去做别的事之前也会查
  await ask('codex', 'tool.before', add, o)
  assert.match(said(await ask('codex', 'tool.before', bash('ls'), o)), /end expected/)
})

test('几个保护一起跑：慢的到点放行、迟到的说明下次带上；签出拦下时不等别的；出错放行', async () => {
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))
  /** 结束一轮：保护整份丢掉，下一次用新给的 */
  const fresh = () => ask('claude', 'turn.beforeEnd', {}, only('verify'))
  const slow = (ms: number, context: string) => async () => ({ before: async () => (await wait(ms), { context }) })
  const run = (guards: HookOptions['guards'], more: HookOptions = {}) =>
    ask('claude', 'tool.before', bash('ls'), {
      ...only('p4-open', 'verify', 'lessons'),
      guardMs: { 'p4-open': 60, verify: 60, lessons: 60 },
      guards,
      ...more,
    })
  const late = { 'p4-open': slow(100, '签出了'), verify: slow(100, '有报错'), lessons: slow(0, '教训') }
  await fresh()
  const t0 = Date.now()
  assert.equal(said(await run(late)), '教训')
  assert.ok(Date.now() - t0 < 100, '三个同时跑，不是一个接一个')
  await wait(60)
  assert.match(said(await run(late)), /^签出了\n\n有报错\n\n教训$/)
  await fresh()

  const stuck = async () => ({ before: () => new Promise<never>(() => {}) })
  const guardMs = { 'p4-open': 2000, verify: 2000, lessons: 2000 }
  const all = { 'p4-open': stuck, verify: stuck, lessons: stuck }
  const t1 = Date.now()
  assert.deepEqual(await run(all, { guardMs, capMs: 30 }), {}, '整个封顶')
  await fresh()
  const deny = async () => ({ before: async () => ({ deny: true, reason: '别人锁着' }) })
  const denied: any = await run({ ...all, 'p4-open': deny }, { guardMs, capMs: 1500 })
  assert.equal(denied.hookSpecificOutput.permissionDecision, 'deny')
  assert.ok(Date.now() - t1 < 1000, '不等另外两个')
  await fresh()
  // 拦下的那次另外两个也算过了：教训记成说过、检查那一批取走了，这次不说就再也不说
  const quiet = async () => ({})
  const none = { 'p4-open': quiet, verify: quiet, lessons: quiet }
  await wait(60) // 上面最后一次迟到的先收掉
  await run(none)
  await fresh()
  const said3 = { ...all, 'p4-open': deny, verify: slow(0, '有报错'), lessons: slow(0, '教训') }
  assert.equal(((await run(said3)) as any).hookSpecificOutput.permissionDecision, 'deny')
  await wait(20)
  await fresh()
  assert.equal(said(await run(none)), '有报错\n\n教训', '下一次带上，隔了一轮也在')
  await fresh()
  const broken = async () => {
    throw new Error('坏了')
  }
  assert.deepEqual(await run({ 'p4-open': broken, verify: broken, lessons: broken }), {})
})

test('在项目的上级目录里开的会话：按要改的文件认项目，后面的命令、结束前跟着它；同时改几个也只有一份状态', async () => {
  const up = path.dirname(root)
  const got: string[] = []
  let made = 0
  const guard = async (c: { project: { id: string } }) => {
    made++
    return {
      before: async (f: any) => (got.push(`${c.project.id} ${f.tool.name}`), {}),
      beforeEnd: async () => (got.push('结束'), { block: false, why: '' }),
    }
  }
  const o = { ...only('p4-open'), guards: { 'p4-open': guard, verify: guard, lessons: guard } }
  const at = (event: Event, more: object) =>
    answerExternalHook(
      { cli: 'claude', cliName: 'claude' },
      { event, cwd: up, native: { ...native(event, up, more), session_id: 'up' } },
      o,
    )
  await at('tool.before', bash('ls'))
  assert.deepEqual(got, [], '认不出是哪个项目')
  await Promise.all(['a.lua', 'b.lua'].map((f) => at('tool.before', claudeEdit(path.join(root, f)))))
  assert.equal(made, 1)
  await at('tool.before', bash('ls'))
  await at('turn.beforeEnd', {})
  assert.deepEqual(got, ['p1 Edit', 'p1 Edit', 'p1 Bash', '结束'])
})

/** 起一次 mount/hook.mjs，像 CLI 那样从 stdin 给原生输入 */
async function runHook(event: Event, more: object | string, env: Record<string, string> = {}) {
  const child = spawn(process.execPath, [path.join(data, 'mount/hook.mjs'), '--agent', 'claude', '--event', event], {
    cwd: sub,
    env: { ...process.env, ...env },
  })
  let out = ''
  child.stdout.on('data', (d) => (out += d))
  child.stdin.on('error', () => {}) // 带着面板标记时它不读就退出
  child.stdin.end(typeof more === 'string' ? more : JSON.stringify(native(event, sub, more)))
  const code = await new Promise((r) => child.on('close', r))
  assert.equal(code, 0)
  return out
}
const servers: http.Server[] = []
after(() => servers.forEach((s) => s.close()))

test(
  '钩子程序：面板的回答原样打印、原话不外传；面板没开时自己签出，p4 不让签才拦；其余一律安静放行',
  { skip },
  async () => {
    const put = (name: string, x: object) =>
      writeFileSync(path.join(data, 'mount', name), JSON.stringify({ v: 1, ...x }))
    await ensureKey(getCli('claude')!, ['p4-open'])
    writeFileSync(path.join(data, 'mount/hook.mjs'), await hookScript())
    put('projects.json', { projects: [{ id: 'p1', name: '游戏', root, p4: true }] })
    const { id, key } = JSON.parse(readFileSync(path.join(data, 'mount/keys/claude.json'), 'utf8'))

    let reply = '{"ok":1}'
    const got: any[] = []
    const panel = http.createServer((req, res) => {
      let raw = ''
      req.on('data', (d) => (raw += d))
      req.on('end', () => {
        const body = JSON.parse(raw)
        if (req.url!.endsWith('/hello'))
          return res.end(JSON.stringify({ proof: createHmac('sha256', key).update(body.nonce).digest('base64url') }))
        got.push({ auth: req.headers.authorization, ...body })
        res.end(reply)
      })
    })
    servers.push(panel.listen(0, '127.0.0.1'))
    await new Promise((r) => panel.once('listening', r))
    put('entry.json', { port: (panel.address() as AddressInfo).port, pid: process.pid, rev: 1 })

    const words = { prompt: '用户原话', last_assistant_message: '回复' }
    assert.equal(await runHook('turn.beforeEnd', { stop_hook_active: false, ...words }), '{"ok":1}')
    assert.equal(got[0].auth, `Bearer ${id}.${key}`)
    assert.equal(got[0].native.stop_hook_active, false)
    assert.ok(!JSON.stringify(got[0]).match(/用户原话|回复/))
    reply = '<html>'
    assert.equal(await runHook('tool.before', bash('ls')), '')
    assert.match(readFileSync(path.join(data, 'mount/hook.log'), 'utf8'), /没收全/)
    assert.equal(await runHook('tool.before', bash('ls'), { AGENT_PANEL_RUN: '1' }), '')
    assert.equal(got.length, 2, '面板启动的会话不来问')

    panel.close()
    ws.patch({ opened: {} })
    ws.inDepot('Content/@锁.lua', 'Content/c.lua')
    for (const f of ['Content/@锁.lua', 'Content/c.lua']) chmodSync(ws.at(f), 0o444)
    const edit = claudeEdit(ws.at('Content/@锁.lua'))
    assert.match(said(JSON.parse(await runHook('tool.before', edit))), /面板没开。已经直接 p4 edit.*Content\/@锁\.lua/)
    assert.equal(await runHook('tool.before', edit), '', '签出以后是可写的，不再管')
    assert.match(said(JSON.parse(await runHook('tool.before', claudeEdit(ws.at('Content/new.lua'))))), /p4 add/)
    assert.match(said(JSON.parse(await runHook('tool.before', bash('rm ../c.lua')))), /p4 delete -k/)
    // 标着删除的文件 p4 edit 不让：文件是只读的，拦下说清楚
    const gone = { action: 'delete', change: 'default' }
    writeFileSync(ws.at('Content/锁.png'), 'x', { mode: 0o444 })
    ws.patch({ opened: { [ws.at('Content/c.lua')]: gone, [ws.at('Content/锁.png')]: gone } })
    const deny = JSON.parse(await runHook('tool.before', claudeEdit(ws.at('Content/c.lua')))).hookSpecificOutput
    assert.equal(deny.permissionDecision, 'deny')
    assert.match(deny.permissionDecisionReason, /can't edit \(already opened for delete\)/)
    // 命令不拦：命令里认的文件不一定准，里面也可能就有 p4 login
    const cmd = JSON.parse(await runHook('tool.before', bash('cp /tmp/x.png ../锁.png'))).hookSpecificOutput
    assert.equal(cmd.permissionDecision, undefined)
    assert.match(cmd.additionalContext, /锁\.png 没签出：.*already opened for delete/)
    assert.equal(await runHook('tool.before', bash('p4 edit -c 5 ../锁.png')), '', '自己签出的不抢')
    // 服务器连不上：不拦
    ws.patch({ down: true })
    assert.match(said(JSON.parse(await runHook('tool.before', claudeEdit(ws.at('Content/c.lua'))))), /服务器连不上/)
    assert.ok(existsSync(ws.at('Content/c.lua')))
    // 输入不对：放行，日志里不带原文
    assert.equal(await runHook('tool.before', 'my-secret-token 不是 JSON'), '')
    const log = readFileSync(path.join(data, 'mount/hook.log'), 'utf8')
    assert.match(log, /不是 JSON 对象/)
    assert.ok(!log.includes('my-secret'))
  },
)
