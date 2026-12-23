/**
 * 每轮留底在真的 P4 工作区里（ADR 0112）：改动卡片列哪些、撤销后文件一字不差、签出状态和变更列表回到改之前。
 * 走的是真实的那条路：自动签出（server/hooks/p4-open.ts）→ 留底（server/hooks/turn-files.ts）→ 写 → 工具后。
 * 本机没有 p4d 时跳过并写明原因，运行见 server/vcs/fixtures/real-p4.ts
 */
import assert from 'node:assert/strict'
import { execSync } from 'node:child_process'
import { chmodSync, existsSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test, { after, afterEach, before } from 'node:test'
import { setLang } from '../../../shared/i18n.ts'
import type { HookFacts } from '../../../shared/hooks/index.ts'
import type { TurnChanges } from '../../../shared/schema.ts'

process.env.AGENT_PANEL_DATA = mkdtempSync(path.join(tmpdir(), 'ap-keep-p4-'))
// 它会带进服务端模块，数据目录在加载时就定了：静态 import 的话测试数据会写进本机真的那份
const { noP4, startP4Sample } = await import('../../vcs/fixtures/real-p4.ts')
const { p4AutoOpen } = await import('../../hooks/p4-open.ts')
const { turnFilesHook } = await import('../../hooks/turn-files.ts')
const { p4Runner } = await import('../../p4-split.ts')
const { spansFileDiff, undoSpans } = await import('../spans.ts')
const { keepNamed } = await import('./ledger.ts')
const { beginKeptTurn, endKeptTurn } = await import('./turn.ts')
// 放在加载之后：加载服务端的语言设置会按系统语言再定一次
setLang('zh')

const skip = noP4
let s: Awaited<ReturnType<typeof startP4Sample>>
before(async () => {
  if (noP4) return
  for (const k of Object.keys(process.env)) if (/^P4/i.test(k)) delete process.env[k]
  s = await startP4Sample()
  Object.assign(process.env, s.p4.env)
})
after(() => s?.p4.stop())
afterEach(async () => {
  if (!s) return
  s.p4.resume()
  s.me.p4(['revert', '-w', '//...'])
  s.me.p4(['sync', '-q'])
  s.me.p4(['clean', '//...'])
})

let calls = 0
/** 一次 CLI 调用：自动签出和留底用同一份。返回跑一次改文件工具、一条命令的函数，结果是自动签出补给模型的话 */
function cli(id: string) {
  const p4 = p4AutoOpen(s.project, p4Runner(s.project), id)
  const hook = turnFilesHook({ taskId: id, cwd: s.project, p4, commands: true })
  const run = async (tool: Omit<HookFacts['tool'] & object, 'id'>, work: () => void) => {
    const facts = { tool: { ...tool, id: `c${++calls}` } } as HookFacts
    await p4.before(facts)
    await hook.before(facts)
    work()
    const said = await p4.after(facts)
    await hook.after(facts)
    return JSON.stringify(said ?? '')
  }
  return {
    edit: (files: string[], work: () => void, input: Record<string, unknown> = {}) =>
      run({ kind: 'edit', name: 'Edit', input, path: files[0], paths: files }, work),
    sh: (command: string, work = () => void execSync(command, { cwd: s.project, stdio: 'pipe', env: process.env })) =>
      run({ kind: 'shell', name: 'Bash', input: { command }, path: '', paths: [] }, work),
  }
}
type Cli = ReturnType<typeof cli>
async function turn(id: string, work: (c: Cli) => unknown, c = cli(id)) {
  let got: TurnChanges | undefined
  await beginKeptTurn(id, s.project, false)
  await work(c)
  await endKeptTurn(id, (x) => (got = x))
  return got
}
const at = (f: string) => path.join(s.project, f)
const names = (c?: TurnChanges) => c?.files.map((f) => `${f.path} +${f.add} -${f.del}`)
const list = (c?: TurnChanges) => c!.files.map((f) => f.path)
const mode = (f: string) => statSync(at(f)).mode & 0o777

test('改、新建、删除、改名：一轮撤完文件一字不差，待提交里什么都不留，只读属性还在', { skip }, async () => {
  const win = readFileSync(at('Source/Win.cpp'))
  const lua = readFileSync(at('Script/main.lua'))
  const hero = readFileSync(at('Source/Hero.h'))
  const c = await turn('u1', async ({ edit }) => {
    await edit(['Source/Win.cpp'], () => writeFileSync(at('Source/Win.cpp'), 'int a;\r\nint bb;\r\n'))
    await edit(['Source/New.cpp'], () => writeFileSync(at('Source/New.cpp'), 'int n;\n'))
    // Codex 的补丁：删一个、给一个改名
    const patch =
      '*** Begin Patch\n*** Delete File: Source/Hero.h\n*** Update File: Script/main.lua\n*** Move to: Script/boot.lua\n*** End Patch'
    await edit(
      ['Source/Hero.h', 'Script/main.lua', 'Script/boot.lua'],
      () => {
        rmSync(at('Source/Hero.h'))
        renameSync(at('Script/main.lua'), at('Script/boot.lua'))
      },
      { command: patch },
    )
  })
  assert.deepEqual(names(c), [
    'Source/Win.cpp +1 -1',
    'Source/New.cpp +1 -0',
    'Source/Hero.h +0 -2',
    'Script/main.lua +0 -5',
    'Script/boot.lua +5 -0',
  ])
  assert.equal(c!.unkept, undefined)
  assert.deepEqual(s.me.opened(), {
    'Game/Source/Win.cpp': 'edit',
    'Game/Source/New.cpp': 'add',
    'Game/Source/Hero.h': 'delete',
    'Game/Script/main.lua': 'move/delete',
    'Game/Script/boot.lua': 'move/add',
  })
  const r = await undoSpans(s.project, c!.spans, list(c))
  assert.deepEqual(r, { ok: true, files: list(c) })
  assert.deepEqual(s.me.opened(), {})
  assert.deepEqual(readFileSync(at('Source/Win.cpp')), win)
  assert.deepEqual(readFileSync(at('Script/main.lua')), lua)
  assert.deepEqual(readFileSync(at('Source/Hero.h')), hero)
  assert.ok(!existsSync(at('Source/New.cpp')) && !existsSync(at('Script/boot.lua')))
  assert.equal(mode('Source/Win.cpp') & 0o222, 0)
  assert.equal(s.me.p4(['diff', '-se', '//...']).out + s.me.p4(['diff', '-sd', '//...']).out, '')
})

test('之前就打开着的留在原来的变更列表；撤第二轮时第一轮的签出还在，两轮都撤完才收回', { skip }, async () => {
  const num = /Change (\d+)/.exec(s.me.must(['change', '-i'], 'Change: new\nDescription:\n\t在做的事\n'))![1]
  s.me.must(['edit', '-c', num, at('Source/Hero.h')])
  writeFileSync(at('Source/Hero.h'), '#pragma once\nextern int Hp;\n// 我写的\n')
  const c1 = cli('u2')
  const one = await turn(
    'u2',
    async ({ edit }) => {
      await edit(['Source/Hero.h', 'Source/Hero.cpp'], () => {
        writeFileSync(at('Source/Hero.h'), '#pragma once\nextern int Hp;\nextern int Mp;\n// 我写的\n')
        writeFileSync(at('Source/Hero.cpp'), '#include "Hero.h"\n\nint Hp = 200;\nint Mp = 50;\n')
      })
    },
    c1,
  )
  // 接着的一轮：同一个 CLI 进程，P4 那边已经打开着
  const two = await turn(
    'u2',
    ({ edit }) =>
      edit(['Source/Hero.cpp'], () =>
        writeFileSync(at('Source/Hero.cpp'), '#include "Hero.h"\n\nint Hp = 300;\nint Mp = 50;\n'),
      ),
    c1,
  )
  assert.ok((await undoSpans(s.project, two!.spans, list(two))).ok)
  assert.match(readFileSync(at('Source/Hero.cpp'), 'utf8'), /Hp = 200/)
  assert.deepEqual(s.me.opened(), { 'Game/Source/Hero.h': `edit@${num}`, 'Game/Source/Hero.cpp': 'edit' })
  assert.ok((await undoSpans(s.project, one!.spans, list(one))).ok)
  assert.equal(readFileSync(at('Source/Hero.h'), 'utf8'), '#pragma once\nextern int Hp;\n// 我写的\n')
  assert.deepEqual(s.me.opened(), { 'Game/Source/Hero.h': `edit@${num}` })
})

test('用户自己把内容改回去了：文件不用写，面板替它签出的照样收回；已经收回的再撤也不出错', { skip }, async () => {
  const c = await turn('u3a', ({ edit }) =>
    edit(['Source/Hero.h', 'Source/New.h'], () => {
      writeFileSync(at('Source/Hero.h'), 'new\n')
      writeFileSync(at('Source/New.h'), 'new\n')
    }),
  )
  writeFileSync(at('Source/Hero.h'), s.me.depot('Game/Source/Hero.h')!, 'latin1')
  const r = { ok: true, files: ['Source/Hero.h', 'Source/New.h'] }
  assert.deepEqual(await undoSpans(s.project, c!.spans, r.files), r)
  assert.deepEqual(s.me.opened(), {})
  assert.equal(mode('Source/Hero.h') & 0o222, 0)
  assert.deepEqual(await undoSpans(s.project, c!.spans, r.files), r)
  assert.deepEqual(s.me.opened(), {})
})

test('先 rm 再写回同名文件：撤完收回签出，不留一个没改动的在待提交里', { skip }, async () => {
  const c = await turn('u3b', async ({ edit, sh }) => {
    await sh('rm -f Source/Hero.h')
    await edit(['Source/Hero.h'], () => writeFileSync(at('Source/Hero.h'), 'new\n'))
  })
  assert.deepEqual(s.me.opened(), { 'Game/Source/Hero.h': 'edit' })
  assert.deepEqual(await undoSpans(s.project, c!.spans, list(c)), { ok: true, files: ['Source/Hero.h'] })
  assert.deepEqual(s.me.opened(), {})
  assert.equal(mode('Source/Hero.h') & 0o222, 0)
})

test('命令删掉、改名的也登记进 P4；挪整个目录、挪进刚建的目录都认得，撤完和之前一样', { skip }, async () => {
  s.me.submit({
    'Game/Old/a.txt': 'a\n',
    'Game/Old/in/b.txt': 'b\n',
    'Game/Old/c.txt': 'c\n',
    'Game/Two/d.txt': 'd\n',
    'Game/Two/e.txt': 'e\n',
    'Game/Over/a.txt': 'a\n',
    'Game/Over/b.txt': 'b\n',
  })
  const c = await turn('u10', async ({ sh, edit }) => {
    await sh('rm -f Source/Hero.h && rm -rf Old/in && echo x > note.txt && rm note.txt')
    await sh('mkdir -p Sub && mv Script/main.lua Sub/')
    await sh('mv Old New')
    // 挪完紧接着又删了一个：不能留一个磁盘上没有的新文件在 P4 里
    await sh('mv Two Three && rm Three/d.txt')
    // 盖掉库里的另一个
    await sh('mv -f Over/a.txt Over/b.txt')
    // 挪过去的接着改得动：没有留着只读
    await edit(['New/c.txt'], () => writeFileSync(at('New/c.txt'), 'cc\n'))
  })
  assert.deepEqual(s.me.opened(), {
    'Game/Source/Hero.h': 'delete',
    'Game/Old/in/b.txt': 'delete',
    'Game/Script/main.lua': 'move/delete',
    'Game/Sub/main.lua': 'move/add',
    'Game/Old/a.txt': 'move/delete',
    'Game/New/a.txt': 'move/add',
    'Game/Old/c.txt': 'move/delete',
    'Game/New/c.txt': 'move/add',
    'Game/Two/d.txt': 'delete',
    'Game/Two/e.txt': 'move/delete',
    'Game/Three/e.txt': 'move/add',
    'Game/Over/a.txt': 'delete',
    'Game/Over/b.txt': 'edit',
  })
  const r = await undoSpans(s.project, c!.spans, list(c))
  assert.ok(r.ok && !r.note && !r.left, JSON.stringify(r))
  assert.deepEqual(s.me.opened(), {})
  assert.equal(s.me.p4(['reconcile', '-n', at('...')]).out, '')
  assert.equal(mode('Old/a.txt') & 0o222, 0)
})

test(
  '挪到 P4 忽略的位置（备份、日志）：只登记删除，不把忽略的文件加进去；本来就忽略着进库的照样是改名',
  { skip },
  async (t) => {
    s.me.submit({
      'Game/Bak/a@1.txt': 'a\n',
      'Game/Bak/in/b.txt': 'b\n',
      'Game/Bak/in/keep.txt': 'k\n',
      'Game/x.log': 'x\n',
    })
    // 设好以后才忽略：x.log 是有意放进库的
    writeFileSync(at('.p4ignore'), '*.log\nSaved/\n*.bak\n')
    process.env.P4IGNORE = '.p4ignore'
    t.after(() => void delete process.env.P4IGNORE)
    const c = await turn('u12', async ({ sh }) => {
      assert.match(await sh('mv Bak/a@1.txt Bak/a@1.txt.bak'), /登记.*删除 Bak\/a@1\.txt。.*a@1\.txt\.bak 是 P4 忽略的/)
      await sh('mkdir -p Saved && mv Bak/in Saved/in')
      await sh('mv x.log y.log')
    })
    assert.deepEqual(s.me.opened(), {
      'Game/Bak/a@1.txt': 'delete',
      'Game/Bak/in/b.txt': 'delete',
      'Game/Bak/in/keep.txt': 'delete',
      'Game/x.log': 'move/delete',
      'Game/y.log': 'move/add',
    })
    assert.ok(existsSync(at('Bak/a@1.txt.bak')) && existsSync(at('Saved/in/b.txt')), '磁盘上的不动')
    const r = await undoSpans(s.project, c!.spans, list(c))
    assert.ok(r.ok && !r.note, JSON.stringify(r))
    assert.deepEqual(s.me.opened(), {})
    assert.equal(readFileSync(at('Bak/a@1.txt'), 'utf8'), 'a\n')
  },
)

test('用户自己先打开着的、刚加进去的被删掉、挪走：撤完留在原来的变更列表，不替他收回', { skip }, async () => {
  s.me.submit({ 'Game/Own/open.h': 'h\n', 'Game/Own/main.lua': 'return 1\n' })
  const num = /Change (\d+)/.exec(s.me.must(['change', '-i'], 'Change: new\nDescription:\n\t在做的事\n'))![1]
  s.me.must(['edit', '-c', num, at('Own/open.h'), at('Own/main.lua')])
  writeFileSync(at('Own/main.lua'), '-- 我写的\n')
  for (const f of ['Own/n1.lua', 'Own/n2.lua']) writeFileSync(at(f), 'n\n')
  s.me.must(['add', '-c', num, at('Own/n1.lua'), at('Own/n2.lua')])
  const before = s.me.opened()
  const c = await turn('u11', async ({ sh }) => {
    await sh('rm -f Own/open.h Own/n1.lua')
    await sh('mv Own/main.lua Own/boot.lua && mv Own/n2.lua Own/n3.lua')
  })
  assert.deepEqual(s.me.opened(), {
    'Game/Own/open.h': `delete@${num}`,
    'Game/Own/main.lua': `move/delete@${num}`,
    'Game/Own/boot.lua': `move/add@${num}`,
    'Game/Own/n3.lua': `add@${num}`,
  })
  const r = await undoSpans(s.project, c!.spans, list(c))
  assert.ok(r.ok && !r.note && !r.left, JSON.stringify(r))
  assert.deepEqual(s.me.opened(), before)
  assert.equal(readFileSync(at('Own/main.lua'), 'utf8'), '-- 我写的\n')
})

test('命令里的删除、改名也留了底：rm、p4 delete、p4 move、mv 都撤得回来', { skip }, async () => {
  const c = await turn('u3', async ({ sh }) => {
    await sh('rm -f Source/Hero.h')
    await sh('p4 delete Source/Win.cpp')
    await sh('p4 edit Script/main.lua && p4 move Script/main.lua Script/start.lua')
    await sh('mv Config/Local.ini Config/Mine.ini')
    await sh('sed -i s/100/150/ Source/Hero.cpp', () => {
      writeFileSync(at('Source/Hero.cpp'), readFileSync(at('Source/Hero.cpp'), 'utf8').replace('100', '150'))
    })
  })
  assert.equal(c!.unkept, undefined, JSON.stringify(c))
  assert.deepEqual(list(c).sort(), [
    'Config/Local.ini',
    'Config/Mine.ini',
    'Script/main.lua',
    'Script/start.lua',
    'Source/Hero.cpp',
    'Source/Hero.h',
    'Source/Win.cpp',
  ])
  const r = await undoSpans(s.project, c!.spans, list(c))
  assert.ok(r.ok && !r.note, JSON.stringify(r))
  assert.deepEqual(s.me.opened(), {})
  assert.equal(s.me.p4(['reconcile', '-n', at('...')]).out, '')
})

test('脚本改的、二进制资源列出来并标明没有留底；只签出没改的、忽略的不列', { skip }, async () => {
  s.me.submit({ 'Game/Config/gen.json': '{}\n', 'Game/Config/big.csv': 'a\n' })
  s.me.p4(['sync', '-q'])
  const c = await turn('u4', async ({ edit, sh }) => {
    await edit(['Content/Hero.uasset'], () => writeFileSync(at('Content/Hero.uasset'), Buffer.from([1, 0, 2, 0, 9])))
    await sh('python3 tools/gen.py', () => {
      s.me.must(['edit', at('Config/gen.json'), at('Config/big.csv'), at('Source/Hero.h')])
      writeFileSync(at('Config/gen.json'), '{"a":1}\n')
      writeFileSync(at('Config/big.csv'), 'a\nb\n')
      writeFileSync(at('Config/made.json'), '1\n')
      s.me.must(['add', at('Config/made.json')])
      writeFileSync(at('Config/loose.json'), '1\n')
    })
    // 命令里写着的新文件：跑之前确实没有，照样有差异、能撤
    await sh('echo x > Config/out.txt')
  })
  assert.deepEqual(names(c), [
    'Content/Hero.uasset +0 -0',
    'Config/big.csv +0 -0',
    'Config/gen.json +0 -0',
    'Config/made.json +0 -0',
    'Config/out.txt +1 -0',
  ])
  assert.deepEqual(
    c!.unkept?.map((x) => `${x.path} ${x.why}`),
    ['Content/Hero.uasset binary', 'Config/big.csv command', 'Config/gen.json command', 'Config/made.json command'],
  )
  const r = await undoSpans(s.project, c!.spans, list(c))
  assert.deepEqual(r, {
    ok: true,
    files: ['Config/out.txt'],
    left: ['Content/Hero.uasset', 'Config/big.csv', 'Config/gen.json', 'Config/made.json'],
  })
  assert.ok(!existsSync(at('Config/out.txt')))
})

test('不为每次改文件多跑 p4：改十次只有自动签出那几条，跑过命令的一轮另加开头、收尾各一条', { skip }, async () => {
  let n = s.p4.calls().length
  await turn('u5', async ({ edit }) => {
    for (let i = 0; i < 10; i++)
      await edit(['Source/Hero.cpp'], () => writeFileSync(at('Source/Hero.cpp'), `int Hp = ${i};\n`))
  })
  const said = s.p4.calls(n).map((a) => a.find((x) => !x.startsWith('-')))
  assert.deepEqual(said, ['fstat', 'edit'])
  n = s.p4.calls().length
  await turn('u5', async ({ sh }) => {
    for (let i = 0; i < 5; i++) await sh(`node -e "${i}"`)
    await sh('grep -n Hp Source/Hero.cpp')
  })
  assert.deepEqual(
    s.p4.calls(n).map((a) => a.find((x) => !x.startsWith('-'))),
    ['fstat', 'fstat'],
  )
})

test('服务器断线：照常留底、照常撤，说明 P4 那边没跟上；恢复后签出状态没坏', { skip }, async () => {
  chmodSync(at('Source/Hero.cpp'), 0o644)
  await s.p4.down()
  try {
    const c = await turn('u6', async ({ edit, sh }) => {
      await edit(['Source/Hero.cpp'], () => writeFileSync(at('Source/Hero.cpp'), 'int Hp = 1;\n'))
      await sh('node build.mjs', () => {})
    })
    assert.deepEqual(names(c), ['Source/Hero.cpp +1 -4'])
    assert.equal(c!.unsure, true)
    const r = await undoSpans(s.project, c!.spans, list(c))
    assert.ok(r.ok && r.note, JSON.stringify(r))
    assert.match(readFileSync(at('Source/Hero.cpp'), 'utf8'), /int Hp = 100;/)
  } finally {
    await s.p4.up()
  }
  assert.deepEqual(s.me.opened(), {})
})

test('改完已经提交了再撤：写回去并重新签出，等用户再交一次；别人独占锁住签不出来就什么都不动', { skip }, async () => {
  const c = await turn('u7', ({ edit }) =>
    edit(['Source/Hero.cpp', 'Source/Two.cpp'], () => {
      writeFileSync(at('Source/Hero.cpp'), 'int Hp = 7;\n')
      writeFileSync(at('Source/Two.cpp'), 'int two;\n')
    }),
  )
  s.me.must(['submit', '-d', '交了'])
  const r = await undoSpans(s.project, c!.spans, list(c))
  assert.ok(r.ok && !r.note, JSON.stringify(r))
  assert.match(readFileSync(at('Source/Hero.cpp'), 'utf8'), /int Hp = 100;/)
  assert.deepEqual(s.me.opened(), { 'Game/Source/Hero.cpp': 'edit', 'Game/Source/Two.cpp': 'delete' })
  s.me.must(['submit', '-d', '退回去'])

  s.me.must(['edit', '-t', 'text+l', at('Source/Win.cpp')])
  s.me.must(['submit', '-d', '独占签出'])
  const d = await turn('u7', ({ edit }) =>
    edit(['Source/Win.cpp', 'Script/main.lua'], () => {
      writeFileSync(at('Source/Win.cpp'), 'int w;\r\n')
      writeFileSync(at('Script/main.lua'), 'return 2\n')
    }),
  )
  s.me.must(['submit', '-d', '又交了'])
  s.mate.p4(['sync', '-q'])
  s.mate.must(['edit', s.mate.at('Game/Source/Win.cpp')])
  await assert.rejects(undoSpans(s.project, d!.spans, list(d)), /P4 不让签出，什么都没撤/)
  assert.equal(readFileSync(at('Source/Win.cpp'), 'utf8'), 'int w;\r\n')
  assert.deepEqual(s.me.opened(), {}, '一起要签出的另一个也没留在待提交里')
  s.mate.p4(['revert', '//...'])
})

test('同事先提交、用户同步过还没 resolve：照样撤得回来，签出留着，说清楚提交前还要先 resolve', { skip }, async () => {
  const [f, other] = ['Script/both.lua', 'Script/mine.lua']
  s.me.submit({ [`Game/${f}`]: 'local a = 1\n', [`Game/${other}`]: 'local b = 1\n' })
  const c = await turn('u9', ({ edit }) =>
    edit([f, other], () => [f, other].forEach((x) => writeFileSync(at(x), 'local c = 2\n'))),
  )
  s.mate.p4(['sync', '-q'])
  s.mate.submit({ [`Game/${f}`]: '-- 同事\nlocal a = 1\n' }, '同事先提交')
  s.me.must(['sync', '-q', at(f)])
  assert.deepEqual(await undoSpans(s.project, c!.spans, list(c)), {
    ok: true,
    files: [f, other],
    resolve: [f],
  })
  assert.equal(readFileSync(at(f), 'utf8'), 'local a = 1\n')
  assert.deepEqual(s.me.opened(), { [`Game/${f}`]: 'edit' })
})

test('钩子没到：和库里的版本对得上就照样能撤，对不上照实标', { skip }, async () => {
  const c = await turn('u8', () => {
    keepNamed('u8', at('Source/Hero.cpp'))
    // 没签出的是只读的，工具自己去掉只读再写
    for (const f of ['Source/Hero.cpp', 'Source/Win.cpp']) chmodSync(at(f), 0o644)
    writeFileSync(at('Source/Hero.cpp'), 'int Hp = 8;\n')
    // 看到调用的时候已经写了一半
    writeFileSync(at('Source/Win.cpp'), 'int q;\r\n')
    keepNamed('u8', at('Source/Win.cpp'))
    writeFileSync(at('Source/Win.cpp'), 'int ww;\r\n')
  })
  assert.deepEqual(names(c), ['Source/Hero.cpp +1 -4', 'Source/Win.cpp +0 -0'])
  assert.deepEqual(c!.unkept, [{ path: 'Source/Win.cpp', why: 'missed' }])
  assert.match(await spansFileDiff(s.project, c!.spans, 'Source/Hero.cpp'), /\+int Hp = 8;/)
  assert.ok((await undoSpans(s.project, c!.spans, ['Source/Hero.cpp'])).ok)
  assert.match(readFileSync(at('Source/Hero.cpp'), 'utf8'), /int Hp = 100;/)
  assert.deepEqual(s.me.opened(), {})
})
