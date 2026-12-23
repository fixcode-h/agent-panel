// P4 改文件前后的签出规则（server/vcs/p4-plan.ts）：钩子、UE 保存、表格保存共用。用例从 UE 插件的 p4-checkout.test.ts 搬来
import assert from 'node:assert/strict'
import { rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { p4Runner, type P4Run } from '../p4-split.ts'
import { fakeP4Workspace, noFakeP4 } from './fixtures/fake-p4.ts'
import { p4Open, p4WritePlan } from './p4-plan.ts'

const root = path.resolve('/proj')
const f = (n: string) => path.join(root, 'Content', n)
const all = () => true

/** 假 p4：depot 里有哪些文件、哪些已经打开；照 -ztag fstat 的格式答 */
function fake(
  depot: Record<string, { action?: string; headAction?: string; type?: string; have?: number; head?: number }>,
  err = '',
) {
  const calls: string[][] = []
  const run: P4Run = async (args) => {
    calls.push(args)
    const out: string[] = []
    const errs: string[] = err ? [err] : []
    for (const a of args.filter((x) => path.isAbsolute(x))) {
      const d = depot[a]
      if (!d) {
        errs.push(`${a} - no such file(s).`)
        continue
      }
      out.push(
        `... clientFile ${a}`,
        `... headAction ${d.headAction ?? 'edit'}`,
        `... headType ${d.type ?? 'binary+l'}`,
      )
      out.push(`... headRev ${d.head ?? 4}`, `... haveRev ${d.have ?? 4}`)
      if (d.action) out.push(`... action ${d.action}`)
    }
    return { ok: true, out: out.join('\n'), err: errs.join('\n') }
  }
  return { run, calls }
}

test('可写但没打开的也签出（以前只签只读的，改动不进变更列表）', async () => {
  const p = fake({ [f('A.uasset')]: {}, [f('B.uasset')]: {} })
  const plan = await p4WritePlan(p.run, [f('A.uasset'), f('B.uasset')], all)
  assert.deepEqual(plan, { edit: [f('A.uasset'), f('B.uasset')], add: [], opened: [], stale: [] })
})

test('已经在某个 pending 里的留在原处；库里没有、库里已删除、本地没有的写完后 add', async () => {
  const p = fake({
    [f('Open.uasset')]: { action: 'edit' },
    [f('Gone.uasset')]: { headAction: 'delete' },
    [f('Missing.uasset')]: {},
  })
  const files = [f('Open.uasset'), f('Gone.uasset'), f('Local.uasset'), f('Missing.uasset')]
  const plan = await p4WritePlan(p.run, files, (x) => x !== f('Missing.uasset'))
  assert.deepEqual(plan, {
    edit: [],
    add: [f('Gone.uasset'), f('Local.uasset'), f('Missing.uasset')],
    opened: [f('Open.uasset')],
    stale: [],
  })
})

test('不在 client 视图里的不管；连不上、没登录原样报错', async () => {
  const out = path.resolve('/elsewhere/X.uasset')
  const view = fake({}, `${out} - file(s) not in client view.`)
  assert.deepEqual(await p4WritePlan(view.run, [out], all), { edit: [], add: [], opened: [], stale: [] })
  const down: P4Run = async () => ({ ok: false, out: '', err: 'Perforce password (P4PASSWD) invalid or unset.' })
  assert.match((await p4WritePlan(down, [f('A.uasset')], all)).error ?? '', /P4PASSWD/)
  assert.deepEqual(await p4WritePlan(down, [], all), { edit: [], add: [], opened: [], stale: [] })
})

test('本地落后的二进制资源列出来让调用方先问；落后的文本文件不算（代码不看远端）', async () => {
  const p = fake({
    [f('Old.uasset')]: { have: 2, head: 5 },
    [f('New.uasset')]: { have: 5, head: 5 },
    [f('Cfg.ini')]: { type: 'text', have: 1, head: 3 },
  })
  const plan = await p4WritePlan(p.run, [f('Old.uasset'), f('New.uasset'), f('Cfg.ini')], all)
  assert.deepEqual(plan.edit, [f('Old.uasset'), f('New.uasset'), f('Cfg.ini')])
  assert.deepEqual(plan.stale, [{ file: f('Old.uasset'), have: 2, head: 5 }])
  assert.ok(!p.calls.some((c) => c[0] === 'sync'), '不替用户更新')
})

test('p4Open：已打开、被忽略不算错；被锁住原样返回', async () => {
  const ok: P4Run = async () => ({ ok: true, out: '', err: 'x - currently opened for edit' })
  assert.equal(await p4Open(ok, 'edit', [f('A.uasset')]), undefined)
  const ign: P4Run = async () => ({ ok: false, out: '', err: "x - ignored file can't be added." })
  assert.equal(await p4Open(ign, 'add', [f('A.uasset')]), undefined)
  const locked: P4Run = async () => ({ ok: false, out: '', err: "x - can't edit exclusive file already opened" })
  assert.match((await p4Open(locked, 'edit', [f('A.uasset')])) ?? '', /exclusive/)
  assert.equal(await p4Open(locked, 'edit', []), undefined)
})

test(
  '标着删除又有新内容的改记成改动、留在原变更列表：删掉又建同名、改名后又建原名（新名字变成单纯新增）',
  { skip: noFakeP4 },
  async () => {
    const ws = fakeP4Workspace()
    const run = p4Runner(ws.root)
    ws.inDepot('del.txt', 'mv.txt', 'gone.txt')
    await run(['delete', '-k', '-c', '12', ws.at('del.txt'), ws.at('gone.txt')])
    await run(['edit', '-c', '34', ws.at('mv.txt')])
    await run(['move', '-k', ws.at('mv.txt'), ws.at('new%401.txt')])
    rmSync(ws.at('gone.txt'))
    const files = [ws.at('del.txt'), ws.at('mv.txt')]
    const plan = await p4WritePlan(run, files)
    assert.deepEqual(plan, { edit: files, add: [], opened: [], stale: [], dropped: files })
    assert.equal(await p4Open(run, 'edit', plan.edit), undefined)
    const now = { 'gone.txt': 'delete@12', 'del.txt': 'edit@12', 'mv.txt': 'edit@34', 'new@1.txt': 'add@34' }
    assert.deepEqual(ws.opened(), now)
    // 新文件写完直接 add 的那条路（没先问过 P4）也认得；本地没有文件的不替用户撤删除
    await run(['revert', '-k', ws.at('del.txt')])
    await run(['delete', '-k', '-c', '12', ws.at('del.txt')])
    assert.match(
      (await p4Open(run, 'add', [ws.at('del.txt'), ws.at('gone.txt')])) ?? '',
      /gone\.txt 标着删除，本地也没有/,
    )
    assert.deepEqual(ws.opened(), now)
    // 改名后的那份不在磁盘上（p4 拆开时报 chmod 出错）：老位置照样改记；库里也被别人删掉了的按新文件加回去
    ws.inDepot('lost.txt', 'late.txt')
    await run(['edit', ws.at('lost.txt')])
    await run(['move', '-k', ws.at('lost.txt'), ws.at('lost2.txt')])
    await run(['delete', '-k', ws.at('late.txt')])
    ws.patch({ depot: { ...ws.depot(), [ws.at('late.txt')]: 'gone' } })
    assert.equal(await p4Open(run, 'add', [ws.at('lost.txt'), ws.at('late.txt')]), undefined)
    assert.deepEqual(ws.opened(), { ...now, 'lost.txt': 'edit', 'lost2.txt': 'add', 'late.txt': 'add' })
  },
)

test(
  'p4 写在 stdout、退出码 0 的「没办成」也认得，原因带出来；库里已有的 add 改成签出，已在别的编号里的留着不算错',
  { skip: noFakeP4 },
  async () => {
    const ws = fakeP4Workspace()
    const run = p4Runner(ws.root)
    ws.inDepot('a.txt', 'b.txt')
    // 本地删掉（没经过 P4）又写了一个
    assert.equal(await p4Open(run, 'add', [ws.at('a.txt')]), undefined)
    assert.deepEqual(ws.opened(), { 'a.txt': 'edit' })
    await run(['edit', '-c', '12', ws.at('b.txt')])
    assert.equal(await p4Open(run, 'edit', [ws.at('b.txt')]), undefined)
    const other: P4Run = async () => ({ ok: true, out: "//d/x - can't change from change 16 - use 'reopen'", err: '' })
    assert.equal(await p4Open(other, 'add', [ws.at('b.txt')]), undefined)
    const refused: P4Run = async () => ({ ok: true, out: "//d/x - can't add (some reason)", err: '' })
    assert.match((await p4Open(refused, 'add', [ws.at('b.txt')])) ?? '', /can't add \(some reason\)/)
    assert.match((await p4Open(run, 'edit', [ws.at('none.txt')])) ?? '', /not on client.*要先 p4 sync/)
  },
)

test('名字里带 @ # % * 的：已有文件签得出来，新文件加得进去，库里没有的不会认错', { skip: noFakeP4 }, async () => {
  const ws = fakeP4Workspace()
  const run = p4Runner(ws.root)
  const names = ['x@1.txt', 'x#1.txt', '100%.txt', 'x*1.txt', 'p%40.txt']
  const old = names.map((n) => `old-${n}`)
  const fresh = names.map((n) => `new-${n}`)
  ws.inDepot(...old)
  for (const n of fresh) writeFileSync(ws.at(n), 'x')
  const plan = await p4WritePlan(run, [...old, ...fresh].map(ws.at))
  assert.deepEqual([plan.edit, plan.add], [old.map(ws.at), fresh.map(ws.at)])
  assert.equal(await p4Open(run, 'edit', plan.edit), undefined)
  assert.equal(await p4Open(run, 'add', plan.add), undefined)
  assert.deepEqual(ws.opened(), Object.fromEntries([...old.map((n) => [n, 'edit']), ...fresh.map((n) => [n, 'add'])]))
  // 插件旧版自己转义好再传进来的：还是这个文件，不会加成另一个
  await run(['revert', '-k', ws.at('new-x%401.txt')])
  assert.equal(await p4Open(run, 'add', [ws.at('new-x%401.txt')]), undefined)
  assert.equal(ws.opened()['new-x@1.txt'], 'add')
})
