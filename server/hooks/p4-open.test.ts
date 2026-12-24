/**
 * P4 改前自动签出（内置钩子 p4-auto-open）：已有文件改前 p4 edit 进 default，新文件写完 p4 add，
 * 已经在 pending 里的不动，项目外和 .tmp/ 不管，P4 报错原样补给模型。运行：npm run test:unit
 */
import assert from 'node:assert/strict'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { p4Runner, type P4Run } from '../p4-split.ts'
import { fakeP4Workspace, noFakeP4 } from '../vcs/fixtures/fake-p4.ts'
import { closeKept, openKept } from '../turn/keep/ledger.ts'
import { p4AutoOpen } from './p4-open.ts'

const dir = mkdtempSync(path.join(tmpdir(), 'agent-panel-p4-open-'))
mkdirSync(path.join(dir, 'Source'), { recursive: true })
mkdirSync(path.join(dir, '.tmp'), { recursive: true })
for (const f of ['Source/a.cpp', 'Source/b.lua', 'Source/mine.h', 'Source/local-only.txt', '.tmp/x.txt'])
  writeFileSync(path.join(dir, f), 'x')
const abs = (f: string) => path.join(dir, f)

/** 模拟一个工作区：depot 里有哪些文件、哪些已经在某个 changelist 里打开；照真实 p4 的输出格式答 */
function fakeP4(
  depot: string[],
  openedIn: Record<string, string> = {},
  fail: Record<string, string> = {},
  /** 本地落后的文件：类型和本地 / 最新版本号 */
  revs: Record<string, { type: string; have: number; head: number; others?: number }> = {},
) {
  const calls: string[][] = []
  const opened = new Map(Object.entries(openedIn).map(([f, cl]) => [abs(f), cl]))
  const inDepot = new Set(depot.map(abs))
  const run: P4Run = async (args) => {
    calls.push(args)
    const files = args.filter((a) => path.isAbsolute(a))
    if (args.includes('fstat')) {
      const out: string[] = []
      const err: string[] = []
      for (const f of files) {
        if (!inDepot.has(f)) {
          err.push(`${f} - no such file(s).`)
          continue
        }
        const rv = revs[path.relative(dir, f)] ?? { type: 'text', have: 3, head: 3 }
        out.push(`... clientFile ${f}`, '... headAction edit', `... headType ${rv.type}`)
        out.push(`... headRev ${rv.head}`, `... haveRev ${rv.have}`)
        // 真的 p4 不是这么写的：它在第二层（`... ... otherOpen 1`，见 vcs/fixtures/p4-replies.json 的 fstat），parseZtag 读不出来，
        // 所以「别人也打开着」实际从没拦过。要不要修在等用户答复（vcs/real-p4.test.ts 里标着 todo），定了一起换
        if (rv.others) out.push(`... otherOpen0 someone@ws`, `... otherOpen ${rv.others}`)
        if (opened.has(f)) out.push(`... action edit`)
        out.push('')
      }
      return { ok: true, out: out.join('\n'), err: err.join('\n') }
    }
    const verb = args[0]
    if (fail[verb]) return { ok: false, out: '', err: fail[verb] }
    for (const f of files) opened.set(f, 'default')
    return { ok: true, out: files.map((f) => `//g/${path.basename(f)}#1 - opened for ${verb}`).join('\n'), err: '' }
  }
  return { run, calls, opened }
}

const edit = (...files: string[]) => ({
  tool: { kind: 'edit' as const, name: 'Edit', input: {}, path: files[0], paths: files },
})

test('改已有文件前 p4 edit 进 default，同一个文件再改不再问 P4', async () => {
  const p4 = fakeP4(['Source/a.cpp', 'Source/b.lua'])
  const o = p4AutoOpen(dir, p4.run)
  const said = (await o.before(edit(abs('Source/a.cpp')))).context ?? ''
  assert.deepEqual(p4.calls.at(-1), ['edit', '-c', 'default', abs('Source/a.cpp')])
  assert.match(said, /已自动 p4 edit 进 default changelist：Source\/a\.cpp/)
  const n = p4.calls.length
  assert.deepEqual(await o.before(edit(abs('Source/a.cpp'))), {})
  assert.equal(p4.calls.length, n, '同一个文件不再跑 p4')
  // 相对路径（Codex 的补丁、sed -i）按项目目录算
  await o.before(edit('Source/b.lua'))
  assert.deepEqual(p4.calls.at(-1), ['edit', '-c', 'default', abs('Source/b.lua')])
})

test('签出过的文件又被收回去了（撤销、用户在 P4V 里提交）：再改时重新签出，不能一直当它开着', async () => {
  const p4 = fakeP4(['Source/a.cpp'])
  const o = p4AutoOpen(dir, p4.run, 'again-task')
  const f = abs('Source/a.cpp')
  const edits = () => p4.calls.filter((c) => c[0] === 'edit').length
  await o.before(edit(f))
  // 同一轮里被收回：P4 把文件设成只读，看得出来
  p4.opened.delete(f)
  chmodSync(f, 0o444)
  assert.match((await o.before(edit(f))).context ?? '', /已自动 p4 edit/)
  chmodSync(f, 0o644)
  assert.equal(edits(), 2)
  // 两轮之间被收回、文件一直可写的工作区（allwrite）：换了一轮就重新问。对话页开着时几轮共用一个 CLI 进程，钩子也是同一份
  await openKept('again-task', dir, false)
  await o.before(edit(f))
  await o.before(edit(f))
  await closeKept('again-task')
  p4.opened.delete(f)
  await openKept('again-task', dir, false)
  assert.match((await o.before(edit(f))).context ?? '', /已自动 p4 edit/)
  assert.equal(edits(), 3)
  const n = p4.calls.length
  await o.before(edit(f))
  assert.equal(p4.calls.length, n, '同一轮里再改不多问')
})

test('隔了几分钟再改同一个文件要重新问：按 Esc 打断没有结束事件，中间提交过的可写文件不能一直当它开着', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() })
  const p4 = fakeP4(['Source/a.cpp'])
  const hook = p4AutoOpen(dir, p4.run)
  await hook.before(edit('Source/a.cpp'))
  p4.opened.delete(abs('Source/a.cpp'))
  t.mock.timers.tick(60_000)
  await hook.before(edit('Source/a.cpp'))
  assert.equal(p4.opened.has(abs('Source/a.cpp')), false, '接着改的不反复问')
  t.mock.timers.tick(6 * 60_000)
  await hook.before(edit('Source/a.cpp'))
  assert.equal(p4.opened.get(abs('Source/a.cpp')), 'default')
})

test('已经在当前 client 某个 pending 里的文件留在原 changelist，不再 edit', async () => {
  const p4 = fakeP4(['Source/mine.h'], { 'Source/mine.h': '1234' })
  const o = p4AutoOpen(dir, p4.run)
  assert.deepEqual(await o.before(edit(abs('Source/mine.h'))), {})
  assert.ok(!p4.calls.some((c) => c[0] === 'edit'))
  assert.equal(p4.opened.get(abs('Source/mine.h')), '1234')
})

test('新文件（库里没有）写完后 p4 add 进 default；没写出来就不 add', async () => {
  const p4 = fakeP4([])
  const o = p4AutoOpen(dir, p4.run)
  const fresh = abs('Source/new.lua')
  assert.deepEqual(await o.before(edit(fresh)), {})
  assert.ok(!p4.calls.some((c) => c[0] === 'add'), '写之前不 add')
  assert.equal(await o.after(edit(fresh)), '', '工具失败、文件没写出来时不 add')
  writeFileSync(fresh, 'x')
  await o.after(edit(fresh))
  assert.deepEqual(p4.calls.at(-1), ['add', '-c', 'default', fresh])
  // 本地有、库里没有的文件也 add
  await o.before(edit(abs('Source/local-only.txt')))
  await o.after(edit(abs('Source/local-only.txt')))
  assert.deepEqual(p4.calls.at(-1), ['add', '-c', 'default', abs('Source/local-only.txt')])
})

test('代码文件不管远端有没有更新直接签出；没法合并的资源本地落后时拦一次让它先问用户，问过就放行', async () => {
  for (const f of ['Content/Hero.uasset', 'Content/Map.umap']) {
    mkdirSync(path.dirname(abs(f)), { recursive: true })
    writeFileSync(abs(f), 'x')
  }
  const p4 = fakeP4(
    ['Source/a.cpp', 'Content/Hero.uasset', 'Content/Map.umap'],
    {},
    {},
    {
      'Source/a.cpp': { type: 'text', have: 3, head: 9 },
      'Content/Hero.uasset': { type: 'binary+l', have: 2, head: 5 },
      'Content/Map.umap': { type: 'binary+l', have: 7, head: 7 },
    },
  )
  const o = p4AutoOpen(dir, p4.run, 'stale-task')
  const code = await o.before(edit(abs('Source/a.cpp')))
  assert.ok(!code.deny, '代码文件落后也直接签出')
  assert.deepEqual(p4.calls.at(-1), ['edit', '-c', 'default', abs('Source/a.cpp')])
  assert.ok(!(await o.before(edit(abs('Content/Map.umap')))).deny, '资源是最新的就直接签出')
  const r = await o.before(edit(abs('Content/Hero.uasset')))
  assert.match(r.deny ?? '', /没法合并的资源.*Content\/Hero\.uasset（本地 #2，最新 #5）.*问用户/)
  assert.ok(!p4.calls.some((c) => c[0] === 'edit' && c.includes(abs('Content/Hero.uasset'))), '拦下时不签出')
  assert.ok(!p4.calls.some((c) => c[0] === 'sync'), '面板自己不 sync')
  // 用户回答后再改（这一轮之后的下一次调用也一样）：不再拦，签出
  const again = await p4AutoOpen(dir, p4.run, 'stale-task').before(edit(abs('Content/Hero.uasset')))
  assert.ok(!again.deny)
  assert.deepEqual(p4.calls.at(-1), ['edit', '-c', 'default', abs('Content/Hero.uasset')])
})

test('命令行里改资源也要过同一道：p4 edit 落后的表格、python .save 别人开着的表格都先拦下问用户', async () => {
  mkdirSync(path.join(dir, 'Data'), { recursive: true })
  for (const f of ['Data/Npc.xlsx', 'Data/Func.xlsx', 'Data/Ok.xlsx']) writeFileSync(abs(f), 'x')
  const p4 = fakeP4(
    ['Data/Npc.xlsx', 'Data/Func.xlsx', 'Data/Ok.xlsx'],
    {},
    {},
    {
      'Data/Npc.xlsx': { type: 'binary', have: 720, head: 722 },
      'Data/Func.xlsx': { type: 'binary', have: 5, head: 5, others: 1 },
      'Data/Ok.xlsx': { type: 'binary', have: 5, head: 5 },
    },
  )
  const sh = (command: string) => ({
    tool: { kind: 'shell' as const, name: 'Bash', input: { command }, path: '', paths: [] },
  })
  const o = p4AutoOpen(dir, p4.run, 'shell-task')
  const a = await o.before(sh(`p4 edit -c default ${abs('Data/Npc.xlsx')}`))
  assert.match(a.deny ?? '', /Data\/Npc\.xlsx（本地 #720，最新 #722）/)
  const b = await o.before(
    sh(
      `python -c "import openpyxl; wb=openpyxl.load_workbook(r'${abs('Data/Func.xlsx')}'); wb.save(r'${abs('Data/Func.xlsx')}')"`,
    ),
  )
  assert.match(b.deny ?? '', /Data\/Func\.xlsx（另有 1 处打开着）/)
  // 只读一下（没有写动作）不管；最新的、没人开着的直接签出
  assert.deepEqual(await o.before(sh(`python read.py ${abs('Data/Ok.xlsx')}`)), {})
  const ok = await o.before(sh(`python fix.py && cp out.xlsx ${abs('Data/Ok.xlsx')}`))
  assert.ok(!ok.deny)
  assert.ok(p4.calls.some((c) => c[0] === 'edit' && c.includes(abs('Data/Ok.xlsx'))))
})

test('命令盖掉、直接改的已有文件也先签出；Agent 自己 p4 edit -c 编号 的不抢在前面签进 default', async () => {
  const p4 = fakeP4(['Source/a.cpp', 'Source/b.lua', 'Source/mine.h'])
  const o = p4AutoOpen(dir, p4.run)
  const sh = (command: string, id: string) => ({
    tool: { kind: 'shell' as const, name: 'Bash', input: { command }, path: '', paths: [], id },
  })
  await o.before(
    sh("cp /tmp/gen.cpp Source/a.cpp && cd Source && sed -i 's/a/b/' b.lua && cp a.cpp ../local.txt", 'c1'),
  )
  assert.deepEqual(p4.calls.at(-1), ['edit', '-c', 'default', abs('Source/b.lua'), abs('Source/a.cpp')])
  // 盖掉的不在库里：是日志、生成物，不替它加进 P4
  await o.before(sh('cp /tmp/x.txt Source/local-only.txt', 'c2'))
  await o.after(sh('cp /tmp/x.txt Source/local-only.txt', 'c2'))
  assert.ok(!p4.calls.some((c) => c[0] === 'add'))

  const n = p4.calls.length
  assert.deepEqual(await o.before(sh('p4 edit -c 5 Source/mine.h && sed -i s/a/b/ Source/mine.h', 'c3')), {})
  assert.deepEqual(
    p4.calls.slice(n).map((c) => c[0]),
    ['-ztag'],
    '只问一次状态',
  )
  assert.equal(o.was(abs('Source/mine.h')), 'edit', '撤销这一轮时知道它原来没打开')
})

test('命令行自己 p4 edit 时 P4 报「不是最新 / 别人打开着」：工具后补一句先问用户，同一行只补一次', async () => {
  const p4 = fakeP4([])
  const o = p4AutoOpen(dir, p4.run, 'after-task')
  const out =
    '//d/C_Npc.xlsx#720 - opened for edit\n... //d/C_Npc.xlsx - must sync/resolve #721,#722 before submitting\n... //d/C_Npc.xlsx - also opened by someone@ws'
  const facts = {
    tool: {
      kind: 'shell' as const,
      name: 'Bash',
      input: { command: 'p4 edit //d/C_Npc.xlsx' },
      path: '',
      paths: [],
      result: { output: out },
    },
  }
  assert.match(await o.after(facts), /不是最新或别人也打开着.*must sync\/resolve.*问用户/)
  assert.equal(await o.after(facts), '')
})

test('项目外的文件和项目的 .tmp/ 不管', async () => {
  const p4 = fakeP4(['.tmp/x.txt'])
  const o = p4AutoOpen(dir, p4.run)
  await o.before(edit(abs('.tmp/x.txt'), path.join(tmpdir(), 'elsewhere.md'), path.join(dir, '..', 'docs', 'a.md')))
  assert.equal(p4.calls.length, 0)
})

test('P4 拒绝签出（独占锁、没登录）时原样告诉模型，不当成功', async () => {
  const p4 = fakeP4(['Source/a.cpp'], {}, { edit: "//g/a.cpp - can't edit exclusive file already opened" })
  const o = p4AutoOpen(dir, p4.run)
  const said = (await o.before(edit(abs('Source/a.cpp')))).context ?? ''
  assert.match(said, /P4 自动签出失败.*can't edit exclusive file/)
  const down: P4Run = async () => ({ ok: false, out: '', err: 'Perforce password (P4PASSWD) invalid or unset.' })
  assert.match(
    (await p4AutoOpen(dir, down).before(edit(abs('Source/a.cpp')))).context ?? '',
    /P4 自动签出没成功.*P4PASSWD/,
  )
  // 服务器没响应：让它照常改、别自己反复跑 p4 去等
  const slow: P4Run = async () => ({ ok: false, out: '', err: 'p4 fstat：超时没有结束' })
  assert.match(
    (await p4AutoOpen(dir, slow).before(edit(abs('Source/a.cpp')))).context ?? '',
    /连不上（p4 fstat：超时没有结束）.*没签出：Source\/a\.cpp.*照常改/,
  )
})

test(
  '改过的文件被 p4 delete / p4 move 走、又在老位置写出来：改记成改动并告诉模型，不当成已经打开过',
  { skip: noFakeP4 },
  async () => {
    const ws = fakeP4Workspace()
    const run = p4Runner(ws.root)
    ws.inDepot('a.lua', 'b.lua')
    const o = p4AutoOpen(ws.root, run)
    const shell = (command: string) => ({
      tool: { kind: 'shell' as const, name: 'Bash', input: { command }, path: '', paths: [], result: { output: '' } },
    })
    await o.before(edit(ws.at('a.lua'), ws.at('b.lua')))
    // 对话中间自己跑了 p4 delete：磁盘上的文件也没了
    await run(['revert', '-k', ws.at('a.lua')])
    await run(['delete', '-k', ws.at('a.lua')])
    rmSync(ws.at('a.lua'))
    await o.after(shell('p4 delete a.lua'))
    assert.deepEqual(await o.before(edit(ws.at('a.lua'))), {}, '写之前不动：还不知道写不写得成')
    writeFileSync(ws.at('a.lua'), 'new')
    assert.match(await o.after(edit(ws.at('a.lua'))), /标着删除还没提交，又有了新内容，已改记成对原文件的改动.*a\.lua/)
    // 改名走的，老位置已经有新文件：改之前就签出好
    await run(['move', '-k', ws.at('b.lua'), ws.at('c.lua')])
    await o.after(shell('p4 move b.lua c.lua'))
    assert.match((await o.before(edit(ws.at('b.lua')))).context ?? '', /已改记成对原文件的改动.*b\.lua/)
    assert.deepEqual(ws.opened(), { 'a.lua': 'edit', 'b.lua': 'edit', 'c.lua': 'add' })
  },
)

test(
  '钩子接到面板上：P4 项目里改文件前真的起 p4 edit，新文件写完起 p4 add',
  { skip: process.platform === 'win32' },
  async () => {
    // 假 p4 命令放在 PATH 最前面：记下每次调用，fstat 按「a.cpp 在库里」回答
    const bin = mkdtempSync(path.join(tmpdir(), 'agent-panel-fake-p4-'))
    const log = path.join(bin, 'calls.log')
    writeFileSync(
      path.join(bin, 'p4'),
      `#!/bin/sh
echo "$*" >> "${log}"
case "$*" in
  *fstat*) for f in "$@"; do case "$f" in */a.cpp) printf '... clientFile %s\\n... headAction edit\\n\\n' "$f";; /*) echo "$f - no such file(s)." >&2;; esac; done;;
  *where*) echo "... path $PWD";;
  *) echo "//g/x#1 - opened";;
esac
`,
    )
    chmodSync(path.join(bin, 'p4'), 0o755)
    const proj = mkdtempSync(path.join(tmpdir(), 'agent-panel-p4-proj-'))
    writeFileSync(path.join(proj, '.p4config'), 'P4CLIENT=c\n')
    writeFileSync(path.join(proj, 'a.cpp'), 'x')
    const data = mkdtempSync(path.join(tmpdir(), 'agent-panel-p4-data-'))
    process.env.AGENT_PANEL_DATA = data
    process.env.PATH = `${bin}${path.delimiter}${process.env.PATH}`
    const { ProjectInput, Task } = await import('../../shared/schema.ts')
    const { hookOptions } = await import('./dispatch.ts')
    const at = '2026-11-23T00:00:00.000Z'
    const h = await hookOptions({
      task: Task.parse({
        id: 'tp4',
        projectId: 'pp4',
        title: 't',
        mode: 'chat',
        status: 'running',
        createdAt: at,
        updatedAt: at,
      }),
      project: { ...ProjectInput.parse({ name: 'p', path: proj }), id: 'pp4' },
      agent: { id: 'a1', name: '执行', origin: '' },
      agents: [],
      cliId: 'claude',
      cwd: proj,
      call: { agentId: 'a1', prompt: '', sessionKey: 'a1', orch: { helper: false, coordinator: false } } as never,
      mark: () => {},
    } as never)
    assert.ok(h.hookEvents?.includes('tool.before') && h.hookEvents.includes('tool.after'))
    assert.ok(h.hookTools?.['tool.before']?.includes('edit') && h.hookTools['tool.after']?.includes('edit'))
    const before = await h.onHook!('tool.before', edit(path.join(proj, 'a.cpp')))
    assert.ok(!before.deny, before.reason ?? '')
    assert.match(before.context ?? '', /已自动 p4 edit/)
    await h.onHook!('tool.before', edit(path.join(proj, 'new.lua')))
    writeFileSync(path.join(proj, 'new.lua'), 'x')
    await h.onHook!('tool.after', edit(path.join(proj, 'new.lua')))
    const calls = readFileSync(log, 'utf8')
    assert.match(calls, new RegExp(`^edit -c default ${path.join(proj, 'a.cpp')}$`, 'm'))
    assert.match(calls, new RegExp(`^add -c default ${path.join(proj, 'new.lua')}$`, 'm'))
  },
)
