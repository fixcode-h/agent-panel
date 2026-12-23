/**
 * 不是 git 的项目派评审时附的改动（./review-kept.ts）：第一次给全部，复看只给新改的，看不到增量的照实说。
 * P4 用真的 p4d（没有时跳过那几条），没有版本管理的用普通目录
 */
import assert from 'node:assert/strict'
import { execSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test, { after, before } from 'node:test'
import type { HookFacts } from '../../shared/hooks/index.ts'
import type { Task as TaskT, Project } from '../../shared/schema.ts'

process.env.AGENT_PANEL_DATA = mkdtempSync(path.join(tmpdir(), 'ap-review-kept-'))
// 它会带进服务端模块，数据目录在加载时就定了：静态 import 的话测试数据会写进本机真的那份
const { noP4, startP4Sample } = await import('../vcs/fixtures/real-p4.ts')
const { Task } = await import('../../shared/schema.ts')
const { p4AutoOpen } = await import('../hooks/p4-open.ts')
const { turnFilesHook } = await import('../hooks/turn-files.ts')
const { p4Runner } = await import('../p4-split.ts')
const { saveBaseline, withBaselineDiff } = await import('../vcs/baseline.ts')
const { dropKept } = await import('../turn/keep/store.ts')
const { beginKeptTurn, endKeptTurn } = await import('../turn/keep/turn.ts')
const { undoSpans } = await import('../turn/spans.ts')
const { keptReviewDiff } = await import('./review-kept.ts')

let s: Awaited<ReturnType<typeof startP4Sample>>
before(async () => {
  if (noP4) return
  for (const k of Object.keys(process.env)) if (/^P4/i.test(k)) delete process.env[k]
  s = await startP4Sample()
  Object.assign(process.env, s.p4.env)
})
after(() => s?.p4.stop())

let calls = 0
async function conv(id: string, dir: string, vcs?: 'p4') {
  const task: TaskT = Task.parse({
    ...{ id, title: 't', projectId: 'p', mode: 'chat', status: 'done', createdAt: '', updatedAt: '' },
  })
  const project = { id: 'p', path: dir } as Project
  const p4 = vcs && p4AutoOpen(dir, p4Runner(dir), id)
  const hook = turnFilesHook({ taskId: id, cwd: dir, p4, commands: true })
  const run = async (tool: object, work: () => void) => {
    const facts = { tool: { ...tool, id: `c${++calls}` } } as HookFacts
    await p4?.before(facts)
    await hook.before(facts)
    work()
    await p4?.after(facts)
    await hook.after(facts)
  }
  await beginKeptTurn(id, dir, false)
  return {
    task,
    edit: async (f: string, text: string | Buffer) => {
      await run({ kind: 'edit', name: 'Edit', input: {}, path: f, paths: [f] }, () =>
        writeFileSync(path.join(dir, f), text),
      )
      if (!task.changes.some((c) => c.path === f)) task.changes.push({ path: f, add: 1, del: 0 })
    },
    sh: (command: string) =>
      run({ kind: 'shell', name: 'Bash', input: { command }, path: '', paths: [] }, () => {
        execSync(command, { cwd: dir, stdio: 'pipe' })
      }),
    /** 和 real-turn 一样包一层版本管理外的文件 */
    review: async (since?: string, files?: string[]) =>
      (await withBaselineDiff(id, dir, (a, b) => keptReviewDiff(task, project, a, b))(since, files)) as Awaited<
        ReturnType<typeof keptReviewDiff>
      > & { diff: string },
  }
}

test(
  'P4：第一次和 have 版本比给全部；复看只给评审之后新改的；命令、二进制改的给整份或照实说给不出',
  { skip: noP4 },
  async () => {
    const at = (f: string) => path.join(s.project, f)
    const c = await conv('r1', s.project, 'p4')
    s.me.must(['edit', at('Source/Hero.h')])
    const cpp = readFileSync(at('Source/Hero.cpp'), 'utf8')
    await c.edit('Source/Hero.cpp', cpp.replace('100', '150'))
    await c.edit('Source/New.cpp', 'int n;\n')
    const first = await c.review()
    assert.match(first.snapshot, /^keep:r1@/)
    assert.match(first.what!, /p4 diff，和工作区的 have 版本比/)
    assert.match(first.diff, /^\+int Hp = 150;$/m)
    assert.match(first.stat, /不在差异里[\s\S]*Source\/New\.cpp/)
    assert.deepEqual(
      [(await c.review(first.snapshot)).stat, (await c.review(first.snapshot)).what],
      ['', '上一轮评审之后的增量'],
    )

    await c.edit('Source/Hero.cpp', `${cpp.replace('100', '150')}int Mp = 50;\n`)
    // 脚本改了签出着、评审那时没碰过的；编辑工具换了一张图
    await c.sh(`node -e "require('fs').appendFileSync(['Source','Hero.h'].join('/'),'// x\\n')"`)
    await c.edit('Content/Hero.uasset', Buffer.from([0, 1, 2, 3, 0, 9]))
    const next = await c.review(first.snapshot, ['Source/New.cpp'])
    assert.equal(
      next.stat,
      [
        'Source/Hero.cpp | +1 -0',
        'Content/Hero.uasset（二进制，给不出差异，只知道改过）',
        'Source/Hero.h（命令行改的，看不到改之前，差异里是整份）',
        'Source/New.cpp（上一轮之后没再改）',
      ].join('\n'),
    )
    assert.match(next.note!, /看不到的在列表里写了原因/)
    assert.match(next.diff, /^\+int Mp = 50;$/m)
    assert.doesNotMatch(next.diff, /\+int Hp = 150/, '上一轮看过的不再当成新改的')
    assert.match(next.diff, /# 看不到增量的几个，是整份（和 have 版本比）[\s\S]*^\+\/\/ x$/m)

    await dropKept('r1')
    const lost = await c.review(next.snapshot)
    assert.match(lost.note!, /上一轮评审接不上了：那次评审时留的底已经清掉了/)
    assert.match(lost.diff, /^\+int Hp = 150;$/m, '退回整份')
  },
)

test('没有版本管理：第一次和改之前比，复看只给新改的；版本管理外那一份不再重复列项目里的文件', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'ap-review-none-'))
  writeFileSync(path.join(dir, 'a.lua'), '1\n2\n')
  const c = await conv('r2', dir)
  // 面板另外给版本管理外的文件拍的底里也有它们（没有版本管理的项目全都算）
  await saveBaseline('r2', [path.join(dir, 'a.lua'), path.join(dir, 'b.lua')])
  await c.edit('a.lua', 'A\n2\n')
  await c.edit('b.lua', 'b\n')
  const first = await c.review()
  assert.equal(first.stat, 'a.lua | +1 -1\nb.lua（新建） | +1 -0')
  assert.match(first.what!, /第一次改它之前比/)
  assert.match(first.diff, /^-1\n\+A$/m)
  assert.equal((await c.review(undefined, ['b.lua'])).stat, 'b.lua（新建） | +1 -0', '交接单点了名的只取那几个')
  await c.edit('a.lua', 'A\nB\n')
  const next = await c.review(first.snapshot)
  assert.equal(next.stat, 'a.lua | +1 -1')
  assert.match(next.diff, /^-2\n\+B$/m)
  assert.doesNotMatch(next.diff, /b\.lua/)
})

test('撤回去了的文件不当成「没有留底」让评审去读；交接单点了名的写明和改之前一样', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'ap-review-undone-'))
  for (const f of ['a.lua', 'b.lua']) writeFileSync(path.join(dir, f), '1\n')
  const c = await conv('r3', dir)
  await c.edit('a.lua', 'A\n')
  await c.edit('b.lua', 'B\n')
  await endKeptTurn('r3', () => {})
  writeFileSync(path.join(dir, 'b.lua'), '1\n')
  assert.equal((await c.review()).stat, 'a.lua | +1 -1')
  assert.equal((await c.review(undefined, ['b.lua'])).stat, 'b.lua（这个对话改的已经撤回去了）')
  // 钩子没赶上、分叉出来的那些才没有留底
  c.task.changes.push({ path: 'c.lua', add: 1, del: 0 })
  assert.equal((await c.review()).stat, 'a.lua | +1 -1\nc.lua（没有留底，直接读文件）')
})

test('撤掉以后别的对话又改了同一个文件：不给评审看，点了名的说明撤回去了；只撤了后一轮的只给剩下的', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'ap-review-gone-'))
  const lines = (over: Record<number, string>) =>
    Array.from({ length: 9 }, (_, i) => `${over[i + 1] ?? i + 1}\n`).join('')
  for (const f of ['a.lua', 'b.lua']) writeFileSync(path.join(dir, f), lines({}))
  const c = await conv('r7', dir)
  // 面板另外给版本管理外的文件拍的底：和现在比，会把别的对话改的也带上
  await saveBaseline(
    'r7',
    ['a.lua', 'b.lua'].map((f) => path.join(dir, f)),
  )
  await c.edit('a.lua', lines({ 1: 'A' }))
  await c.edit('b.lua', lines({ 1: 'A' }))
  const one = await endTurn(c.task)
  await beginKeptTurn('r7', dir, false)
  await c.edit('b.lua', lines({ 1: 'A', 5: 'B' }))
  const two = await endTurn(c.task)
  assert.ok((await undoSpans(dir, one.spans, ['a.lua'])).ok)
  assert.ok((await undoSpans(dir, two.spans, ['b.lua'])).ok)
  const other = await conv('r7-other', dir)
  await other.edit('a.lua', lines({ 9: 'other' }))
  await other.edit('b.lua', lines({ 1: 'A', 9: 'other' }))
  const first = await c.review()
  assert.equal(first.stat, 'b.lua | +1 -1')
  assert.match(first.diff, /^-1\n\+A$/m)
  assert.doesNotMatch(first.diff, /other|\+B/)
  for (const since of [undefined, first.snapshot])
    assert.equal((await c.review(since, ['a.lua'])).stat, 'a.lua（这个对话改的已经撤回去了）')
})

test('P4：撤回去了的文件不列进「不在差异里」让评审去读，新加的、点了名的照样列', { skip: noP4 }, async () => {
  s.me.must(['revert', '//...'])
  const at = (f: string) => path.join(s.project, f)
  const [cpp, h] = ['Source/Hero.cpp', 'Source/Hero.h'].map((f) => readFileSync(at(f)))
  const c = await conv('r4', s.project, 'p4')
  await c.edit('Source/Hero.cpp', cpp.toString().replace('100', '150'))
  await c.edit('Source/Hero.h', `${h}// x\n`)
  await c.edit('Source/New2.cpp', 'int n;\n')
  await endKeptTurn('r4', () => {})
  s.me.must(['revert', at('Source/Hero.h')])
  assert.match((await c.review(undefined, ['Source/Hero.h'])).stat, /不在差异里.*\nSource\/Hero\.h$/)
  // 撤掉以后别的对话又改了它：不能把别的对话改的当成这个对话的给评审
  const other = await conv('r4-other', s.project, 'p4')
  await other.edit('Source/Hero.h', `${h}// other\n`)
  const all = await c.review()
  assert.doesNotMatch(`${all.stat}${all.diff}`, /Source\/Hero\.h|other/)
  assert.match(all.diff, /^\+int Hp = 150;$/m)
  assert.match(all.stat, /Hero\.cpp\n（.*不在差异里.*）\nSource\/New2\.cpp$/)
})

/** 一轮收尾：改动记到总结上，和 runner 一样 */
const endTurn = async (task: TaskT) => {
  await endKeptTurn(task.id, (turnChanges) =>
    task.messages.push({ ...{ id: 'm', role: 'agent', at: '', text: '' }, tools: [], turnChanges } as never),
  )
  return task.messages.at(-1)!.turnChanges!
}

test('脚本新生成的二进制不当成撤回去了：第一次评审照样列', async () => {
  const c = await conv('r5', mkdtempSync(path.join(tmpdir(), 'ap-review-made-')))
  await c.sh(`node -e "require('fs').writeFileSync(process.argv[1], Buffer.from([80,75,3,4,0]))" Items.xlsx`)
  await endTurn(c.task)
  for (const named of [undefined, ['Items.xlsx']])
    assert.equal((await c.review(undefined, named)).stat, 'Items.xlsx（没有留底，直接读文件）')
})

test(
  'P4：脚本新建没 add 的源码照样列；撤了那一轮、脚本改的那个没有留底没动，还给它的差异，不派空评审',
  { skip: noP4 },
  async () => {
    s.me.must(['revert', '//...'])
    s.me.must(['edit', path.join(s.project, 'Source/Hero.h')])
    const c = await conv('r6', s.project, 'p4')
    const cpp = readFileSync(path.join(s.project, 'Source/Hero.cpp'))
    await c.edit('Source/Hero.cpp', `${cpp}// y\n`)
    await c.sh(`node -e "require('fs').writeFileSync(process.argv[1], 'int g;')" Source/Gen.h`)
    await c.sh(`node -e "require('fs').appendFileSync(['Source','Hero.h'].join('/'),'// x\\n')"`)
    const turn = await endTurn(c.task)
    assert.match((await c.review()).stat, /不在差异里.*\nSource\/Gen\.h$/)
    // 撤这一轮：有留底的写回去，没有留底的留着，整轮标成已撤销
    s.me.must(['revert', path.join(s.project, 'Source/Hero.cpp')])
    rmSync(path.join(s.project, 'Source/Gen.h'))
    turn.revertedAt = 'now'
    c.task.changes = []
    const left = await c.review()
    assert.match(left.diff, /^\+\/\/ x$/m)
    assert.match(left.stat, /^\S*Hero\.h$/, '只剩它')
  },
)
