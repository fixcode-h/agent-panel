/** 没有 git 快照的项目：某次评审之后又改了什么（./since.ts）。SVN、没有版本管理的目录里；P4 的见 ./since-p4.test.ts */
import assert from 'node:assert/strict'
import { execSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import type { HookFacts } from '../../../shared/hooks/index.ts'
import type { TaskMessage } from '../../../shared/schema.ts'

process.env.AGENT_PANEL_DATA = mkdtempSync(path.join(tmpdir(), 'ap-since-data-'))
const { forgetTask } = await import('../../runtime/task-state.ts')
const { turnFilesHook } = await import('../../hooks/turn-files.ts')
const { takenOver } = await import('./ledger.ts')
const { dropKept } = await import('./store.ts')
const { beginKeptTurn, endKeptTurn } = await import('./turn.ts')
const { keptDiffOf, keptSince, keptWhole, markReview } = await import('./since.ts')

type T = Parameters<typeof keptSince>[0]
let calls = 0
/** 一个对话：真的工具前后钩子，消息里照真实流程记下每轮改动和编辑工具的调用 */
function conv(id: string, dir = mkdtempSync(path.join(tmpdir(), 'ap-since-'))) {
  const hook = turnFilesHook({ taskId: id, cwd: dir, commands: true })
  const task: T = { id, messages: [], changes: [] }
  const at = (f: string) => path.join(dir, f)
  const say = (over: Record<string, unknown>) => {
    const m = { id: `m${++calls}`, role: 'agent', text: '', at: new Date().toISOString(), tools: [], ...over }
    task.messages.push(m as unknown as TaskMessage)
  }
  const run = async (tool: object, work: () => void) => {
    const facts = { tool: { ...tool, id: `c${++calls}` } } as HookFacts
    await hook.before(facts)
    work()
    await hook.after(facts)
  }
  const c = {
    dir,
    task,
    put: (f: string, text: string | Buffer) => {
      mkdirSync(path.dirname(at(f)), { recursive: true })
      writeFileSync(at(f), text)
    },
    read: (f: string) => readFileSync(at(f), 'utf8'),
    /** 编辑工具改一个文件；null 是删掉 */
    edit: async (f: string, text: string | Buffer | null) => {
      say({ tools: [{ name: 'Edit', kind: 'edit', label: f }] })
      await run({ kind: 'edit', name: 'Edit', input: {}, path: f, paths: [f] }, () =>
        text === null ? rmSync(at(f)) : c.put(f, text),
      )
    },
    sh: (command: string) =>
      run({ kind: 'shell', name: 'Bash', input: { command }, path: '', paths: [] }, () => {
        execSync(command, { cwd: dir, stdio: 'pipe' })
      }),
    begin: () => beginKeptTurn(id, dir, false),
    end: () => endKeptTurn(id, (turnChanges) => say({ turnChanges })),
    turn: async (work: () => Promise<void>) => {
      await c.begin()
      await work()
      await c.end()
    },
    mark: async () => (await markReview(task, dir))!.mark,
    since: async (mark: string, o?: { accepted?: string }) => {
      const r = await keptSince(task, dir, mark, o)
      return 'lost' in r ? r.lost : r.files.map((f) => `${f.path} ${f.whole ?? `+${f.add} -${f.del}`}`).sort()
    },
    diff: async (mark: string) => {
      const r = await keptSince(task, dir, mark)
      return 'lost' in r ? r.lost : keptDiffOf(id, r.files, 0)
    },
  }
  return c
}

test('没再改就是空的；又改了只有新改的那几行，跨了几轮也一样；改回评审时的样子不算', async () => {
  const c = conv('s1')
  c.put('a.lua', '1\n2\n3\n')
  await c.turn(async () => {
    await c.edit('a.lua', 'A\n2\n3\n')
    await c.edit('new.lua', 'n\n')
  })
  await c.begin()
  await c.edit('b.lua', 'b\n')
  const mark = await c.mark()
  assert.deepEqual(await c.since(mark), [])
  await c.edit('a.lua', 'A\n2\nC\n')
  assert.deepEqual(await c.since(mark), ['a.lua +1 -1'], '同一轮里评审之后改的')
  await c.end()
  await c.turn(() => c.edit('b.lua', 'b\nbb\n'))
  assert.deepEqual(await c.since(mark), ['a.lua +1 -1', 'b.lua +1 -0'])
  const diff = await c.diff(mark)
  assert.match(diff, /^-3\n\+C$/m)
  assert.doesNotMatch(diff, /\+A|new\.lua/, '评审看过的不再给')
  await c.turn(async () => {
    await c.edit('a.lua', 'A\n2\n3\n')
    await c.edit('b.lua', null)
  })
  assert.deepEqual(await c.since(mark), ['b.lua +0 -1'])
})

test('命令行改的：评审时改过的、命令里看得出动哪个的都有增量；看不出改之前什么样的照实说；评审之前就改了的不算', async () => {
  const c = conv('s2')
  for (const f of ['a.lua', 'b.lua', 'c.lua', 'early.lua']) c.put(f, '1\n2\n')
  await c.begin()
  await c.edit('a.lua', 'A\n2\n')
  await c.sh('printf "early\\n" >> early.lua')
  const mark = await c.mark()
  await c.end()
  assert.deepEqual(await c.since(mark), [], '同一轮里、派评审之前命令改的已经看过了')
  await c.turn(async () => {
    // 不经编辑工具：脚本改评审过的文件、sed 改没碰过的、写进一个已有的、新建一个
    await c.sh("node -e \"require('fs').appendFileSync('a.lua','3\\n')\" a.lua")
    await c.sh('sed -i s/1/9/ b.lua')
    await c.sh('printf "x\\n" >> c.lua')
    await c.sh('printf "x\\n" > d.lua')
    await c.sh('head -c 64 /dev/zero > out.bin')
  })
  assert.deepEqual(await c.since(mark), ['a.lua +1 -0', 'b.lua +1 -1', 'c.lua command', 'd.lua +1 -0'])
  assert.ok(existsSync(path.join(c.dir, 'out.bin')), '命令新建的二进制是产物，不算')
})

test('这一轮还没结束时命令刚改的也算', async () => {
  const c = conv('s3')
  c.put('a.lua', '1\n')
  await c.begin()
  await c.edit('a.lua', '2\n')
  const mark = await c.mark()
  await c.sh('printf "x\\n" > d.lua')
  assert.deepEqual(await c.since(mark), ['d.lua +1 -0'])
})

test('同一个目录里别的对话改的不算到自己头上，差异里也只有自己那几行', async () => {
  const a = conv('s4a')
  const b = conv('s4b', a.dir)
  a.put('a.lua', '1\n2\n3\n')
  a.put('b.lua', '1\n')
  await a.begin()
  await b.begin()
  await a.edit('a.lua', 'A\n2\n3\n')
  await a.edit('b.lua', 'A\n')
  const mark = await a.mark()
  await b.edit('a.lua', 'A\nBBB\n3\n')
  await b.edit('b.lua', 'B\n')
  assert.deepEqual(await a.since(mark), [])
  await a.edit('a.lua', 'A\nBBB\nCCC\n')
  assert.deepEqual(await a.since(mark), ['a.lua +1 -1'])
  assert.doesNotMatch(await a.diff(mark), /^\+BBB/m)
})

test('问别的对话接着改之前是什么样：几百个文件只读一遍它们的记录；外层、里层目录的都算，不相干的不算', async () => {
  const a = conv('s4c')
  const inner = conv('s4d', path.join(a.dir, 'sub'))
  const apart = conv('s4e')
  a.put('sub/x.lua', '1\n')
  a.put('sub/y.lua', '1\n')
  apart.put('x.lua', '1\n')
  await inner.turn(() => inner.edit('x.lua', '2\n'))
  await inner.turn(() => inner.edit('y.lua', '2\n'))
  await apart.turn(() => apart.edit('x.lua', '2\n'))
  const at = (c: typeof a, f: string) => path.join(c.dir, f)
  const taken = takenOver('s4c', a.dir)
  assert.ok(await taken(at(a, 'sub/x.lua'), ''))
  // 盘上的记录没了照样答得出来：后面的文件不再一个个去读
  await dropKept('s4d')
  assert.ok(await taken(at(a, 'sub/y.lua'), ''))
  assert.equal(await taken(at(a, 'sub/y.lua'), new Date(Date.now() + 1000).toISOString()), undefined)
  assert.equal(await taken(at(apart, 'x.lua'), ''), undefined)
})

test('用户在外面改了评审过的文件：要再看', async () => {
  const c = conv('s5')
  await c.turn(() => c.edit('a.lua', '1\n'))
  const mark = await c.mark()
  c.put('a.lua', '1\n用户加的\n')
  assert.deepEqual(await c.since(mark), ['a.lua +1 -0'])
})

test('两轮之间子任务改的、用户接着发了新消息没人收：照样算又改了', async () => {
  const c = conv('s6')
  await c.turn(() => c.edit('a.lua', '1\n'))
  const mark = await c.mark()
  await c.edit('sub.lua', 'x\n')
  await c.turn(() => c.edit('b.lua', '1\n'))
  assert.deepEqual(await c.since(mark), ['b.lua +1 -0', 'sub.lua +1 -0'])
})

test('接不上的说明原因，不当成没改：留底清掉、分叉出来的、旧记录、换了目录、重启漏了一段命令', async () => {
  const c = conv('s7')
  await c.begin()
  await c.edit('a.lua', '1\n')
  const mark = await c.mark()
  assert.match(String(await c.since('')), /没有记下当时的内容/)
  assert.match(String(await c.since(mark.replace('s7@', 'other@'))), /分叉/)
  assert.match(String(((await keptSince(c.task, tmpdir(), mark)) as { lost: string }).lost), /换了目录/)
  // 只改过文件、没跑命令的重启：盘上记着，接得上
  await c.edit('b.lua', '1\n')
  forgetTask('s7')
  assert.deepEqual(await c.since(mark), ['b.lua +1 -0'])
  // 评审之后跑过会改东西的命令，还没查它改了什么就重启了：说不清
  await c.sh('printf "x\\n" > d.lua')
  forgetTask('s7')
  assert.match(String(await c.since(mark)), /重启/)
  // 收了这一轮、又开了新的一轮也一样；重新评审过（有了新标记）就又接得上
  await c.turn(async () => {})
  assert.match(String(await c.since(mark)), /重启/)
  const again = await c.mark()
  assert.deepEqual(await c.since(again), [])
  await dropKept('s7')
  assert.match(String(await c.since(again)), /清掉/)
})

test('查完了命令改了什么再重启：接得上', async () => {
  const c = conv('s8')
  await c.turn(() => c.edit('a.lua', '1\n'))
  const mark = await c.mark()
  await c.turn(() => c.sh('printf "x\\n" > d.lua'))
  forgetTask('s8')
  assert.deepEqual(await c.since(mark), ['d.lua +1 -0'])
})

test('父对话收下以后又接着改：只看收下之后动过的', async () => {
  const c = conv('s9')
  await c.turn(() => c.edit('a.lua', '1\n'))
  const mark = await c.mark()
  await c.turn(async () => {
    await c.edit('a.lua', '2\n')
    await c.edit('b.lua', '1\n')
  })
  await new Promise((r) => setTimeout(r, 5))
  const accepted = new Date().toISOString()
  await new Promise((r) => setTimeout(r, 5))
  assert.deepEqual(await c.since(mark, { accepted }), [])
  await c.turn(() => c.edit('b.lua', '1\n2\n'))
  assert.deepEqual(await c.since(mark, { accepted }), ['b.lua +1 -0'])
})

test('第一次评审：和这个对话第一次改它之前比，没有库里的版本也有差异', async () => {
  const c = conv('s10')
  c.put('a.lua', '1\n2\n')
  await c.turn(() => c.edit('a.lua', '1\nB\n'))
  await c.turn(() => c.edit('a.lua', 'A\nB\n'))
  const all = await keptWhole(c.task, c.dir, 'none')
  assert.deepEqual(
    all.map((f) => [f.path, f.add, f.del]),
    [['a.lua', 2, 2]],
  )
  assert.match(await keptDiffOf('s10', all, 0), /-1\n-2\n\+A\n\+B/)
})
