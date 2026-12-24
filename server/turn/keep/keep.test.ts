/** 每轮留底（ADR 0112）：没有版本管理的目录里也成立的那部分——记到哪一轮、编码、撤销的规则、上限和清理。P4 的状态见 ./keep-p4.test.ts */
import assert from 'node:assert/strict'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { setLang } from '../../../shared/i18n.ts'
import type { TurnChanges } from '../../../shared/schema.ts'

process.env.AGENT_PANEL_DATA = mkdtempSync(path.join(tmpdir(), 'ap-keep-data-'))
const { forgetTask } = await import('../../runtime/task-state.ts')
const { spansFileDiff, spansNameStatus, undoSpans } = await import('../spans.ts')
const { commandEnds, commandStarts, takeCommands } = await import('./commands.ts')
const { turnFilesHook } = await import('../../hooks/turn-files.ts')
const { keepAfter, keepBefore, keepNamed, markKept, stepsSince } = await import('./ledger.ts')
const { keptBefore, snapBytes } = await import('./read.ts')
const { getBlob, KEEP_DAYS, keepDir, putBlob, sweepKept } = await import('./store.ts')
const { beginKeptTurn, endKeptTurn } = await import('./turn.ts')
// 放在加载之后：加载服务端的语言设置会按系统语言再定一次
setLang('zh')

const project = () => mkdtempSync(path.join(tmpdir(), 'ap-keep-'))
const read = (dir: string, f: string) => readFileSync(path.join(dir, f), 'utf8')
const write = (dir: string, f: string, s: string | Buffer) => {
  mkdirSync(path.dirname(path.join(dir, f)), { recursive: true })
  writeFileSync(path.join(dir, f), s)
}

/** 编辑工具改一次：工具前、写、工具后 */
async function edit(id: string, dir: string, files: string[], work: () => void) {
  const abs = files.map((f) => path.join(dir, f))
  await keepBefore(
    id,
    abs.map((f) => ({ abs: f })),
  )
  work()
  await keepAfter(id, abs)
}
/** 一轮：开始、跑 work、结束，返回记下的改动 */
async function turn(id: string, dir: string, work: () => void | Promise<void>, carry = false) {
  let got: TurnChanges | undefined
  await beginKeptTurn(id, dir, carry)
  await work()
  await endKeptTurn(id, (c) => (got = c))
  return got
}
const names = (c?: TurnChanges) => c?.files.map((f) => `${f.path} +${f.add} -${f.del}`)

test('一轮的改动：行数、差异、新建修改删除，撤销后一字不差', async () => {
  const dir = project()
  write(dir, 'a.txt', 'one\ntwo\nthree\n')
  write(dir, 'old/gone.txt', 'x\ny\n')
  // 上一轮用户自己改的不算
  write(dir, 'user.txt', 'mine\n')
  const c = await turn('k1', dir, async () => {
    await edit('k1', dir, ['a.txt'], () => write(dir, 'a.txt', 'one\nTWO\nthree\n'))
    await edit('k1', dir, ['a.txt'], () => write(dir, 'a.txt', 'one\nTWO\nthree\nfour\n'))
    await edit('k1', dir, ['sub/new.txt', 'old/gone.txt'], () => {
      write(dir, 'sub/new.txt', 'n1\nn2\n')
      rmSync(path.join(dir, 'old/gone.txt'))
    })
    // 被拒绝的改动：工具前到了，什么都没写
    await keepBefore('k1', [{ abs: path.join(dir, 'user.txt') }])
  })
  assert.deepEqual(names(c), ['a.txt +2 -1', 'sub/new.txt +2 -0', 'old/gone.txt +0 -2'])
  assert.equal(c!.unkept, undefined)
  const files = c!.files.map((f) => f.path)
  assert.deepEqual(Object.fromEntries(await spansNameStatus(dir, c!.spans, files)), {
    'a.txt': 'modified',
    'sub/new.txt': 'added',
    'old/gone.txt': 'deleted',
  })
  const diff = await spansFileDiff(dir, c!.spans, 'a.txt')
  assert.match(diff, /^diff --git a\/a\.txt b\/a\.txt\n/)
  assert.match(diff, /\n-two\n\+TWO\n three\n\+four\n?$/)
  assert.equal(((await keptBefore(c!.spans, 'a.txt')) as Buffer).toString(), 'one\ntwo\nthree\n')
  assert.equal(await keptBefore(c!.spans, 'sub/new.txt'), null)

  const r = await undoSpans(dir, c!.spans, files)
  assert.deepEqual(r, { ok: true, files })
  assert.equal(read(dir, 'a.txt'), 'one\ntwo\nthree\n')
  assert.equal(read(dir, 'old/gone.txt'), 'x\ny\n')
  assert.ok(!existsSync(path.join(dir, 'sub/new.txt')))
})

test('没改文件的一轮不记；改完又改回去的记一条空的：卡片上不列，也不会被当成还没记上的改动', async () => {
  const dir = project()
  write(dir, 'a.txt', '1\n')
  const c = await turn('k2', dir, async () => {
    await edit('k2', dir, ['a.txt'], () => write(dir, 'a.txt', '2\n'))
    await edit('k2', dir, ['a.txt'], () => write(dir, 'a.txt', '1\n'))
  })
  assert.deepEqual([c?.files, c?.spans.length], [[], 1])
  assert.equal(await turn('k2', dir, () => {}), undefined)
})

test('按字节写回：GBK、UTF-8 BOM、UTF-16、CRLF、没有结尾换行、只读属性都不变', async () => {
  const dir = project()
  const gbk = Buffer.from([0xd1, 0xaa, 0xc1, 0xbf, 0x3d, 0x31, 0x0d, 0x0a, 0x6d, 0x70, 0x3d, 0x32]) // 血量=1\r\nmp=2
  const wide = (text: string) => Buffer.from(`\ufeff${text}`, 'utf16le')
  const files: Record<string, [Buffer, Buffer]> = {
    'gbk.ini': [gbk, Buffer.concat([gbk.subarray(0, 5), Buffer.from('9'), gbk.subarray(6)])],
    'bom.cs': [Buffer.from('\ufeffint a;\r\nint b;\r\n'), Buffer.from('\ufeffint a;\r\nint c;\r\n')],
    'wide.ini': [wide('[a]\r\nb=1\r\nc=1\r\nd=1\r\n'), wide('[a]\r\nb=2\r\nc=1\r\nd=1\r\n')],
    'crlf.txt': [Buffer.from('a\r\nb\r\nc'), Buffer.from('a\r\nB\r\nc')],
  }
  for (const [f, [was]] of Object.entries(files)) write(dir, f, was)
  chmodSync(path.join(dir, 'crlf.txt'), 0o444)
  const c = await turn('k3', dir, async () => {
    for (const [f, [, now]] of Object.entries(files))
      await edit('k3', dir, [f], () => {
        const p = path.join(dir, f)
        chmodSync(p, 0o644)
        writeFileSync(p, now)
        if (f === 'crlf.txt') chmodSync(p, 0o444)
      })
  })
  assert.deepEqual(names(c), ['gbk.ini +1 -1', 'bom.cs +1 -1', 'wide.ini +1 -1', 'crlf.txt +1 -1'])
  assert.match(await spansFileDiff(dir, c!.spans, 'gbk.ini'), /-血量=1/)
  // 之后别处又改了一行：只撤这一轮的，别人的那一行留着，编码不变
  write(dir, 'wide.ini', wide('[a]\r\nb=2\r\nc=1\r\nd=1\r\ne=注释\r\n'))
  const r = await undoSpans(dir, c!.spans, Object.keys(files))
  assert.ok(r.ok)
  for (const f of ['gbk.ini', 'bom.cs', 'crlf.txt']) assert.deepEqual(readFileSync(path.join(dir, f)), files[f][0], f)
  assert.deepEqual(readFileSync(path.join(dir, 'wide.ini')), wide('[a]\r\nb=1\r\nc=1\r\nd=1\r\ne=注释\r\n'))
  assert.equal(statSync(path.join(dir, 'crlf.txt')).mode & 0o777, 0o444)
})

test('之后又改过：别处的保留，同一处的算冲突，有一个冲突就一个都不动', async () => {
  const dir = project()
  const body = 'l1\nl2\nl3\nl4\nl5\nl6\nl7\nl8\nl9\n'
  write(dir, 'a.txt', body)
  write(dir, 'b.txt', body)
  const c = await turn('k4', dir, () =>
    edit('k4', dir, ['a.txt', 'b.txt', 'n.txt'], () => {
      write(dir, 'a.txt', body.replace('l2', 'AI'))
      write(dir, 'b.txt', body.replace('l2', 'AI'))
      write(dir, 'n.txt', 'new\n')
    }),
  )
  write(dir, 'a.txt', body.replace('l2', 'AI').replace('l9', 'USER'))
  write(dir, 'b.txt', body.replace('l2', 'USER'))
  write(dir, 'n.txt', 'new\nuser\n')
  const all = ['a.txt', 'b.txt', 'n.txt']
  assert.deepEqual(await undoSpans(dir, c!.spans, all), {
    ok: false,
    conflicts: [
      { path: 'b.txt', reason: '这一轮改过的地方后来又被改过' },
      { path: 'n.txt', reason: '这一轮新建的文件后来又被改过' },
    ],
  })
  assert.match(read(dir, 'a.txt'), /AI/)
  assert.ok((await undoSpans(dir, c!.spans, ['a.txt'])).ok)
  assert.equal(read(dir, 'a.txt'), body.replace('l9', 'USER'))
  // 编辑器存盘时把整个文件的换行换掉了：照样能撤，换行用现在的
  write(dir, 'b.txt', body.replace('l2', 'AI').replaceAll('\n', '\r\n').replace('l9', 'USER'))
  assert.ok((await undoSpans(dir, c!.spans, ['b.txt'])).ok)
  assert.equal(read(dir, 'b.txt'), body.replaceAll('\n', '\r\n').replace('l9', 'USER'))
})

test('两个对话在同一个目录里同时改：各记各的，撤一个不碰另一个的', async () => {
  const dir = project()
  const body = 'l1\nl2\nl3\nl4\nl5\nl6\nl7\nl8\nl9\n'
  write(dir, 'a.txt', body)
  await beginKeptTurn('p1', dir, false)
  await beginKeptTurn('p2', dir, false)
  const f = path.join(dir, 'a.txt')
  // p1 等着批准（工具前到了），p2 先写完，p1 才写
  await keepBefore('p1', [{ abs: f }])
  await edit('p2', dir, ['a.txt'], () => write(dir, 'a.txt', body.replace('l9', 'P2')))
  write(dir, 'a.txt', body.replace('l9', 'P2').replace('l1', 'P1'))
  await keepAfter('p1', [f])
  await edit('p2', dir, ['only2.txt'], () => write(dir, 'only2.txt', '2\n'))
  const got: Record<string, TurnChanges> = {}
  await Promise.all([endKeptTurn('p1', (c) => (got.p1 = c)), endKeptTurn('p2', (c) => (got.p2 = c))])
  assert.deepEqual(names(got.p1), ['a.txt +1 -1'])
  assert.deepEqual(names(got.p2), ['a.txt +1 -1', 'only2.txt +1 -0'])
  assert.match(await spansFileDiff(dir, got.p1.spans, 'a.txt'), /-l1\n\+P1/)
  assert.doesNotMatch(await spansFileDiff(dir, got.p1.spans, 'a.txt'), /^[-+]P2/m)
  assert.ok((await undoSpans(dir, got.p2.spans, ['a.txt', 'only2.txt'])).ok)
  assert.equal(read(dir, 'a.txt'), body.replace('l1', 'P1'))
})

test('撤一个对话的时候别的对话还在做：撤销写的那几下不算到它头上，撤它也不会把撤掉的带回来', async () => {
  const dir = project()
  const lines = (o: Record<number, string>) => [1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => `${o[n] ?? n}\n`).join('')
  const files = ['a.txt', 'wait.txt', 'cmd.txt']
  for (const f of files) write(dir, f, lines({}))
  const one = await turn('v1', dir, () =>
    edit('v1', dir, files, () => files.forEach((f) => write(dir, f, lines({ 1: 'A' })))),
  )
  await new Promise((r) => setTimeout(r, 5))
  const two = await turn('v2', dir, async () => {
    await edit('v2', dir, ['a.txt'], () => write(dir, 'a.txt', lines({ 1: 'A', 9: 'B' })))
    // wait.txt 在等用户批准，cmd.txt 写在正跑着的命令里
    const wait = path.join(dir, 'wait.txt')
    await keepBefore('v2', [{ abs: wait }])
    await commandStarts('v2', dir, 'node gen.mjs cmd.txt', 'c1')
    assert.ok((await undoSpans(dir, one!.spans, files)).ok)
    commandEnds('v2', 'c1')
    write(dir, 'wait.txt', lines({ 9: 'B' }))
    await keepAfter('v2', [wait])
  })
  assert.deepEqual(names(two), ['a.txt +1 -1', 'wait.txt +1 -1'], '撤第 1 行的不算，cmd.txt 不是它改的')
  assert.ok((await undoSpans(dir, two!.spans, ['a.txt', 'wait.txt'])).ok)
  for (const f of files) assert.equal(read(dir, f), lines({}), f)
})

test('子任务、节点在两轮之间改的，算进接着做的那一轮；用户发新消息开始的一轮不算', async () => {
  const dir = project()
  write(dir, 'a.txt', '1\n')
  write(dir, 'b.txt', '1\n')
  assert.ok(await turn('k5', dir, () => edit('k5', dir, ['a.txt'], () => write(dir, 'a.txt', '2\n'))))
  await edit('k5', dir, ['b.txt'], () => write(dir, 'b.txt', '2\n'))
  assert.deepEqual(names(await turn('k5', dir, () => {}, true)), ['b.txt +1 -1'])
  await edit('k5', dir, ['b.txt'], () => write(dir, 'b.txt', '3\n'))
  assert.equal(await turn('k5', dir, () => {}), undefined)
})

test('面板中途重启：这一轮接着记，之前改的还在', async () => {
  const dir = project()
  write(dir, 'a.txt', '1\n')
  await beginKeptTurn('k6', dir, false)
  await edit('k6', dir, ['a.txt'], () => write(dir, 'a.txt', '2\n'))
  forgetTask('k6')
  const c = await turn('k6', dir, () => edit('k6', dir, ['a.txt'], () => write(dir, 'a.txt', '3\n')))
  assert.deepEqual(names(c), ['a.txt +1 -1'])
  assert.ok((await undoSpans(dir, c!.spans, ['a.txt'])).ok)
  assert.equal(read(dir, 'a.txt'), '1\n')
  // 收好的一轮重启后不再接上
  forgetTask('k6')
  assert.equal(await turn('k6', dir, () => {}), undefined)
})

test('连着两轮一起撤、只撤前一轮', async () => {
  const lines = (a: string, g: string) => `${a}\nb\nc\nd\ne\nf\n${g}\n`
  const twice = async (id: string) => {
    const dir = project()
    write(dir, 'a.txt', lines('a', 'g'))
    const put = (s: string) => turn(id, dir, () => edit(id, dir, ['a.txt'], () => write(dir, 'a.txt', s)))
    return { dir, one: (await put(lines('A', 'g')))!.spans, two: (await put(lines('A', 'G')))!.spans }
  }
  const x = await twice('k7')
  assert.ok((await undoSpans(x.dir, x.one, ['a.txt'])).ok)
  assert.equal(read(x.dir, 'a.txt'), lines('a', 'G'))
  const y = await twice('k7a')
  assert.ok((await undoSpans(y.dir, [...y.one, ...y.two], ['a.txt'])).ok)
  assert.equal(read(y.dir, 'a.txt'), lines('a', 'g'))
})

test('同一处改过两轮的文件先单独撤过：再撤后一轮、撤整个对话、改过再撤，都不当成冲突', async () => {
  const dir = project()
  write(dir, 'a.txt', 'x\ny\n')
  const put = (n: number) =>
    turn('k7b', dir, () =>
      edit('k7b', dir, ['a.txt', 'n.txt', 'z.txt'], () => {
        write(dir, 'a.txt', `x${n}\ny\n`)
        write(dir, 'n.txt', `${n}\n`)
        write(dir, 'z.txt', `${n}\n`)
      }),
    )
  const [one, two] = [(await put(1))!.spans, (await put(2))!.spans]
  const spans = [...one, ...two]
  const all = ['a.txt', 'n.txt', 'z.txt']
  assert.ok((await undoSpans(dir, spans, ['a.txt'])).ok)
  assert.ok((await undoSpans(dir, spans, ['n.txt'])).ok)
  // 卡片默认是「这一轮」：两个单独撤过的比这一轮开始时还早，不动；剩下的只撤这一轮
  assert.deepEqual(await undoSpans(dir, two, all), { ok: true, files: all })
  assert.deepEqual([read(dir, 'a.txt'), read(dir, 'z.txt')], ['x\ny\n', '1\n'])
  assert.ok(!existsSync(path.join(dir, 'n.txt')))
  assert.deepEqual(await undoSpans(dir, spans, all), { ok: true, files: all }, '已经还原好的也算撤完')
  assert.ok(!existsSync(path.join(dir, 'z.txt')))
  // 撤掉以后又让 Agent 改了一轮，再撤：前两轮早就不在了，不拿它们去合
  spans.push(...(await put(3))!.spans)
  assert.ok((await undoSpans(dir, spans, all)).ok)
  assert.equal(read(dir, 'a.txt'), 'x\ny\n')
  assert.ok(!existsSync(path.join(dir, 'n.txt')))
})

test('单独撤掉以后别的对话改了同一处、自己又改了别处：撤整个对话只撤后来改的，别人的留着', async () => {
  const dir = project()
  const lines = (a: string, z: string) => `${a}\n2\n3\n4\n5\n6\n7\n8\n${z}\n`
  write(dir, 'a.txt', lines('1', '9'))
  const put = (id: string, a: string, z: string) =>
    turn(id, dir, () => edit(id, dir, ['a.txt'], () => write(dir, 'a.txt', lines(a, z))))
  // 别人改成的和撤掉的一样、不一样都要留着
  for (const [i, theirs] of ['ONE', 'other'].entries()) {
    const one = await put(`k7c${i}`, 'ONE', '9')
    assert.ok((await undoSpans(dir, one!.spans, ['a.txt'])).ok)
    await put(`k7d${i}`, theirs, '9')
    const two = await put(`k7c${i}`, theirs, 'NINE')
    assert.ok((await undoSpans(dir, [...one!.spans, ...two!.spans], ['a.txt'])).ok)
    assert.equal(read(dir, 'a.txt'), lines(theirs, '9'))
    write(dir, 'a.txt', lines('1', '9'))
  }
})

test('工作流运行没有改动卡片：不留底、不盯目录，但它改的文件不算到同目录别的对话头上', async () => {
  const dir = project()
  write(dir, 'a.txt', '1\n')
  const hook = turnFilesHook({ taskId: 'run1', cwd: dir, commands: true })
  const c = await turn('k12', dir, async () => {
    await commandStarts('k12', dir, 'node build.mjs a.txt', 'c')
    const sh = { tool: { kind: 'shell', name: 'Bash', id: 's', input: { command: 'node x.mjs' }, path: '', paths: [] } }
    await hook.before(sh as never)
    assert.equal(takeCommands('run1'), undefined)
    const ed = { tool: { kind: 'edit', name: 'Edit', id: 'e', input: {}, path: 'a.txt', paths: ['a.txt'] } }
    await hook.before(ed as never)
    write(dir, 'a.txt', '2\n')
    await hook.after(ed as never)
    commandEnds('k12', 'c')
  })
  assert.equal(c, undefined)
  assert.ok(!existsSync(keepDir('run1')))
})

test('二进制、命令改的照样列出来，标明没有留底；一起撤时只撤有留底的', async () => {
  const dir = project()
  write(dir, 'Hero.uasset', Buffer.from([1, 0, 2, 0]))
  write(dir, 'a.txt', '1\n')
  write(dir, 'gen/table.json', '{}\n')
  write(dir, 'untouched.txt', 'x\n')
  const c = await turn('k8', dir, async () => {
    await edit('k8', dir, ['Hero.uasset'], () => write(dir, 'Hero.uasset', Buffer.from([1, 0, 3, 0])))
    await edit('k8', dir, ['a.txt'], () => write(dir, 'a.txt', '2\n'))
    await commandStarts('k8', dir, 'python tool.py --out gen/table.json --in untouched.txt', 'c1')
    write(dir, 'gen/table.json', '{"a":1}\n')
    write(dir, 'said-nothing.txt', 'x\n')
    commandEnds('k8', 'c1')
  })
  assert.deepEqual(names(c), ['Hero.uasset +0 -0', 'a.txt +1 -1', 'gen/table.json +0 -0'])
  assert.deepEqual(c!.unkept, [
    { path: 'Hero.uasset', why: 'binary' },
    { path: 'gen/table.json', why: 'command' },
  ])
  assert.equal(await spansFileDiff(dir, c!.spans, 'gen/table.json'), '')
  assert.deepEqual(await undoSpans(dir, c!.spans, ['Hero.uasset', 'a.txt', 'gen/table.json']), {
    ok: true,
    files: ['a.txt'],
    left: ['Hero.uasset', 'gen/table.json'],
  })
  assert.equal(read(dir, 'a.txt'), '1\n')
  await assert.rejects(undoSpans(dir, c!.spans, ['gen/table.json']), /没有留底/)
})

test('命令跑着的时候别的对话改的、命令跑完以后用户改的，不算命令改的', async () => {
  const dir = project()
  for (const f of ['mine.txt', 'theirs.txt', 'later.txt']) write(dir, f, '1\n')
  await beginKeptTurn('q2', dir, false)
  const c = await turn('q1', dir, async () => {
    await commandStarts('q1', dir, 'node build.mjs mine.txt theirs.txt', 'c')
    write(dir, 'mine.txt', '2\n')
    await edit('q2', dir, ['theirs.txt'], () => write(dir, 'theirs.txt', '2\n'))
    commandEnds('q1', 'c')
  })
  assert.deepEqual(names(c), ['mine.txt +0 -0'])

  // 别的对话刚改完、这边的命令紧接着开始：不能因为写的时间挨着命令就算到命令头上；命令后来真的又改了它才算
  const near = (after: () => void | Promise<void>) =>
    turn('q1', dir, async () => {
      await edit('q2', dir, ['gen/x.txt'], () => write(dir, 'gen/x.txt', `${Math.random()}\n`))
      await commandStarts('q1', dir, 'node build.mjs gen', 'c')
      await after()
      commandEnds('q1', 'c')
    })
  assert.equal(await near(() => {}), undefined)
  const again = await near(async () => {
    await new Promise((r) => setTimeout(r, 20))
    write(dir, 'gen/x.txt', 'formatted\n')
  })
  assert.deepEqual(names(again), ['gen/x.txt +0 -0'])
})

test('工具前钩子没到：新建的认得出，改过的照实标没有留底', async (t) => {
  const dir = project()
  // 时钟停住：这一轮从哪一毫秒开始是定的
  const now = Date.now()
  t.mock.timers.enable({ apis: ['Date'], now })
  for (const f of ['a.txt', 'late.txt', 'denied.txt']) {
    write(dir, f, '1\n')
    utimesSync(path.join(dir, f), 1, 1)
  }
  const c = await turn('k9', dir, () => {
    for (const f of ['a.txt', 'n.txt', 'same.txt', 'denied.txt']) keepNamed('k9', path.join(dir, f))
    write(dir, 'a.txt', '2\n')
    write(dir, 'n.txt', 'n\n')
    // CLI 已经写完了才看到它报的改动：内容和现在一样，也不能当成没改
    write(dir, 'late.txt', '2\n')
    // 文件系统的时间比时钟慢几毫秒：一开始就写的，看上去比这一轮还早
    utimesSync(path.join(dir, 'late.txt'), (now - 4) / 1000, (now - 4) / 1000)
    keepNamed('k9', path.join(dir, 'late.txt'))
  })
  assert.deepEqual(names(c), ['a.txt +0 -0', 'n.txt +1 -0', 'late.txt +0 -0'])
  assert.deepEqual(c!.unkept, [
    { path: 'a.txt', why: 'missed' },
    { path: 'late.txt', why: 'missed' },
  ])
  assert.ok((await undoSpans(dir, c!.spans, ['a.txt', 'n.txt'])).ok)
  assert.ok(!existsSync(path.join(dir, 'n.txt')))
})

test('标记：取得回那一刻的内容，之后没动过的不在里面', async () => {
  const dir = project()
  for (const f of ['a.txt', 'b.txt', 'c.txt']) write(dir, f, '1\n')
  await turn('m1', dir, () =>
    edit('m1', dir, ['a.txt', 'b.txt'], () => (write(dir, 'a.txt', '2\n'), write(dir, 'b.txt', '2\n'))),
  )
  await beginKeptTurn('m1', dir, false)
  await edit('m1', dir, ['a.txt'], () => write(dir, 'a.txt', '3\n'))
  const { mark } = (await markKept('m1'))!
  assert.match(mark, /^keep:m1@/)
  const since = async () => (await stepsSince('m1', dir, mark.replace('keep:m1@', '')))!.steps
  assert.equal((await since()).size, 0)
  await edit('m1', dir, ['a.txt', 'c.txt'], () => (write(dir, 'a.txt', '4\n'), write(dir, 'c.txt', '2\n')))
  let turnChanges: TurnChanges | undefined
  await endKeptTurn('m1', (c) => (turnChanges = c))
  await turn('m1', dir, () => edit('m1', dir, ['a.txt'], () => write(dir, 'a.txt', '5\n')))
  const at = await since()
  assert.deepEqual([...at.keys()].sort(), ['a.txt', 'c.txt'])
  assert.equal((await snapBytes('m1', at.get('a.txt')![0].from))!.toString(), '3\n')
  assert.equal((await snapBytes('m1', at.get('c.txt')![0].from))!.toString(), '1\n')
  // 标记把这一轮切成两步，撤这一轮仍然回到这一轮之前
  write(dir, 'a.txt', '4\n')
  assert.ok((await undoSpans(dir, turnChanges!.spans, ['a.txt'])).ok)
  assert.equal(read(dir, 'a.txt'), '2\n')
})

test('项目外的、面板放临时文件的目录不记；改名按删除加新建记', async () => {
  const dir = project()
  const out = project()
  write(dir, 'old.txt', 'a\nb\n')
  const c = await turn('k10', dir, async () => {
    await edit('k10', dir, ['.tmp/x.txt', path.relative(dir, path.join(out, 'y.txt'))], () => {
      write(dir, '.tmp/x.txt', 'x')
      write(out, 'y.txt', 'y')
    })
    await edit('k10', dir, ['old.txt', 'new.txt'], () =>
      renameSync(path.join(dir, 'old.txt'), path.join(dir, 'new.txt')),
    )
  })
  assert.deepEqual(names(c), ['old.txt +0 -2', 'new.txt +2 -0'])
  assert.ok((await undoSpans(dir, c!.spans, ['old.txt', 'new.txt'])).ok)
  assert.equal(read(dir, 'old.txt'), 'a\nb\n')
  assert.ok(!existsSync(path.join(dir, 'new.txt')))
})

test('上限：太大的、装不下的标没有留底；留底坏了宁可不撤也不写坏的', async () => {
  const dir = project()
  write(dir, 'big.log', 'x'.repeat(2 * 1024 * 1024 + 1))
  const c = await turn('k11', dir, () => edit('k11', dir, ['big.log'], () => write(dir, 'big.log', 'y\n')))
  assert.deepEqual(c!.unkept, [{ path: 'big.log', why: 'large' }])
  // 随机内容压不小：一份就到上限，第二份存不下；存过的再存一次不算新的
  const a = Buffer.from(Array.from({ length: 4000 }, (_, i) => (i * 7919) % 251))
  const h = await putBlob('cap', a, 5000)
  assert.ok(h)
  assert.equal(await putBlob('cap', Buffer.concat([a, a.map((x) => x ^ 0x5a), a.map((x) => x ^ 0x33)]), 300), undefined)
  assert.equal(await putBlob('cap', a, 300), h)
  writeFileSync(path.join(keepDir('cap'), 'blobs', h.slice(0, 2), `${h}.gz`), 'broken')
  assert.equal(await getBlob('cap', h), undefined)
})

test('清理：归档过了一天的、记录不在了的、很久没动的清掉；正在跑的、刚归档的、回收站里的留着；清掉后照实说', async () => {
  const dir = project()
  write(dir, 'a.txt', '0\n')
  const KEPT = ['live', 'busy', 'justArch', 'trash']
  const made: Record<string, TurnChanges> = {}
  for (const id of [...KEPT, 'arch', 'idle', 'lost'])
    made[id] = (await turn(id, dir, () => edit(id, dir, ['a.txt'], () => write(dir, 'a.txt', `${id}\n`))))!
  const now = Date.now()
  const old = new Date(now - (KEEP_DAYS + 1) * 86_400_000).toISOString()
  const fresh = new Date(now).toISOString()
  const tasks: Record<string, { archived: boolean; updatedAt: string; deletedAt?: string }> = {
    live: { archived: false, updatedAt: fresh },
    busy: { archived: true, updatedAt: old },
    arch: { archived: true, updatedAt: old },
    justArch: { archived: true, updatedAt: fresh },
    trash: { archived: false, updatedAt: old, deletedAt: old },
    idle: { archived: false, updatedAt: old },
  }
  const gone = await sweepKept({
    get: async (id) => (id in made ? (tasks[id] ?? null) : { archived: false, updatedAt: fresh }),
    workingTasks: () => [{ id: 'busy' }],
  })
  assert.deepEqual(gone.sort(), ['arch', 'idle', 'lost'])
  for (const id of KEPT) assert.ok(existsSync(keepDir(id)), id)
  assert.ok(!existsSync(keepDir('arch')))
  await assert.rejects(undoSpans(dir, made.arch.spans, ['a.txt']), /留底已经清掉了/)
  await assert.rejects(spansFileDiff(dir, made.arch.spans, 'a.txt'), /留底已经清掉了/)
})
