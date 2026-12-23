import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

// 落盘目录换成临时目录：要在 import 存储模块之前设好
const data = mkdtempSync(path.join(tmpdir(), 'fi-data-'))
process.env.AGENT_PANEL_DATA = data
const root = mkdtempSync(path.join(tmpdir(), 'fi-proj-'))
const put = (rel: string) => {
  mkdirSync(path.dirname(path.join(root, rel)), { recursive: true })
  writeFileSync(path.join(root, rel), '')
}
for (const f of [
  'README.md',
  'Source/Game/Player.cpp',
  'Source/Game/Player.h',
  'Saved/Logs/Game.log',
  'Content/UI/WBP_Main.uasset',
])
  put(f)

const { initFileIndex, projectIndex, statusOf, touchFiles, closeAll } = await import('./registry.ts')
const { fileIndexRun } = await import('./agent-tool.ts')
const { INDEX_DIR, listIndexFiles } = await import('./store.ts')
const { IndexUnit, unitKey } = await import('./unit.ts')
const { verifyTree } = await import('./walk.ts')
const { skipRule } = await import('../../shared/file-index/rules.ts')

const base = { id: 'p1', name: '测试', path: root, searchExclude: ['Saved'] }
let project = base as never
const pushes: string[] = []
let askDelay = 0
const slow = <T>(v: T) => new Promise<T>((r) => setTimeout(() => r(v), askDelay))
initFileIndex({
  getProject: async (id) => (id === 'p1' ? project : undefined),
  listProjects: async () => [project],
  docRoot: () => slow(undefined),
  pluginRoots: () => slow([]),
  push: (id, s) => pushes.push(`${id}:${s.state}`),
})

after(async () => {
  await closeAll()
  rmSync(root, { recursive: true, force: true })
  rmSync(data, { recursive: true, force: true })
})

test('第一次用时建好：排除目录不收，按名字找、按文件夹取', async () => {
  const idx = (await projectIndex('p1'))!
  assert.ok(await idx.ready(10_000))
  assert.deepEqual(
    idx.find('player').map((h) => h.path),
    ['Source/Game/Player.h', 'Source/Game/Player.cpp'],
  )
  assert.equal(idx.find('game.log').length, 0, 'Saved 是排除目录')
  assert.deepEqual(await idx.list('Content/UI'), { files: ['Content/UI/WBP_Main.uasset'], dirs: [] })
  const s = (await statusOf('p1'))!
  assert.equal(s.state, 'ready')
  assert.equal(s.files, 4)
})

test('面板写了文件：touch 返回时已经能查到；外面删的文件 refresh 后没了', async () => {
  const idx = (await projectIndex('p1'))!
  put('Source/Game/Enemy.cpp')
  await touchFiles([path.join(root, 'Source/Game/Enemy.cpp')], 'panel')
  assert.deepEqual(
    idx.find('enemy').map((h) => h.path),
    ['Source/Game/Enemy.cpp'],
  )
  rmSync(path.join(root, 'Source/Game/Player.h'))
  // 目录修改时间的精度：同一毫秒内改两次时核对可能看不出来，等一下再删
  const r = await idx.refresh('Source')
  assert.ok(r.checked >= 1)
  assert.deepEqual(
    idx.find('player').map((h) => h.path),
    ['Source/Game/Player.cpp'],
  )
})

test('同时要整体核对时只跑一次，核对完状态回到就绪', async () => {
  const idx = (await projectIndex('p1'))!
  const [a, b] = [idx.refresh(), idx.refresh()]
  const during = (await statusOf('p1'))!
  assert.equal(during.state, 'verifying')
  // 核对也报进度（总数是表里的目录数），侧栏和状态卡按它画百分比
  assert.ok((during.roots[0].progress?.expect ?? 0) > 0, '核对中带进度')
  const [ra, rb] = await Promise.all([a, b])
  assert.deepEqual(ra, rb, '第二次等的是同一次核对')
  const done = (await statusOf('p1'))!
  assert.equal(done.state, 'ready')
  assert.equal(done.roots[0].progress, undefined, '核对完不再带进度')
})

test('file_index 工具：找到的给相对路径，没找到时说明排除目录', async () => {
  const run = fileIndexRun({ projectId: 'p1', projectPath: root, workDir: root, exclude: ['Saved'] })
  const hit = await run({ action: 'find', query: 'wbp' })
  assert.match(hit.text, /Content\/UI\/WBP_Main\.uasset/)
  const miss = await run({ action: 'find', query: 'game.log' })
  assert.match(miss.text, /没找到/)
  assert.match(miss.text, /Saved/)
  const ls = await run({ action: 'list', dir: 'Source/Game' })
  assert.match(ls.text, /Source\/Game\/Enemy\.cpp/)
  const bad = await run({ action: 'list', dir: 'Saved' })
  assert.ok(bad.error)
})

test('file_index：没找到时先按目录核对再查，面板外刚生成的文件也能找到', async () => {
  const run = fileIndexRun({ projectId: 'p1', projectPath: root, workDir: root, exclude: ['Saved'] })
  put('Content/UI/WBP_Shop.uasset')
  const r = await run({ action: 'find', query: 'wbp_shop' })
  assert.match(r.text, /WBP_Shop\.uasset/)
  assert.match(r.text, /已按目录核对一遍/)
})

test('文档根、插件目录问得慢（P4 项目）：只在第一次等，之后的查询不再现问', async () => {
  closeAll()
  askDelay = 1500
  const t0 = Date.now()
  await projectIndex('p1')
  assert.ok(Date.now() - t0 >= 1400, '第一次要问')
  const run = fileIndexRun({ projectId: 'p1', projectPath: root, workDir: root, exclude: ['Saved'] })
  const t1 = Date.now()
  const hit = await run({ action: 'find', query: 'enemy' })
  assert.match(hit.text, /Enemy\.cpp/)
  assert.ok(Date.now() - t1 < 1000, `查一次用了 ${Date.now() - t1}ms`)
  askDelay = 0
})

test('落盘：关掉后重新打开从盘上读回，不用重建', async () => {
  const idx = (await projectIndex('p1'))!
  await idx.rebuild()
  closeAll()
  assert.equal((await listIndexFiles()).length, 1)
  const again = (await projectIndex('p1'))!
  assert.ok(await again.ready(10_000))
  assert.deepEqual(
    again.find('enemy').map((h) => h.path),
    ['Source/Game/Enemy.cpp'],
  )
})

// ---------- 关掉时正忙着 ----------

const big = mkdtempSync(path.join(tmpdir(), 'fi-big-'))
after(() => rmSync(big, { recursive: true, force: true }))
/** 目录要多到几毫秒读不完：下面都要赶在读到一半时关掉 */
const fill = (sub: string, n: number) => {
  for (let i = 0; i < n; i++) {
    mkdirSync(path.join(big, sub, `d${i}`, 'in'), { recursive: true })
    writeFileSync(path.join(big, sub, `d${i}`, 'in', `f${i}.txt`), '')
  }
}
fill('old', 800)
const spec = { root: big, source: 'project', exclude: [], vcsOnly: false, watch: 'on' as const }
type Unit = InstanceType<typeof IndexUnit>
/** closeAt：在这个状态下读到第 500 个目录时关掉（进度每 500 个目录报一次，不靠掐时间） */
const unit = (closeAt?: 'building' | 'verifying'): Unit => {
  const u: Unit = new IndexUnit(spec, () => {
    if (u.state === closeAt && (u.progress?.dirs ?? 0) >= 500) u.close()
  })
  return u
}
const until = async (ok: () => unknown, what: string) => {
  for (let i = 0; i < 2000 && !ok(); i++) await new Promise((r) => setTimeout(r, 1))
  assert.ok(ok(), what)
}
const saved = async () => (await listIndexFiles()).find((f) => f.key === unitKey(spec))?.head
/** 关掉以后等它手上的事做完：不再盯，也没有把没读完的当成读完了 */
const stopped = async (u: Unit) => {
  await u.ready()
  await u.idle()
  assert.equal(u.status().watching, 'none', '关掉以后又重新盯上了')
}

test('关掉时正在建、在读回、在核对：马上停下，不再盯，照样能查', async () => {
  // 第一次建到一半
  const a = unit('building')
  assert.equal(await a.ready(), false, '没建好就关掉了，不能说建好了')
  await stopped(a)
  assert.equal(a.state, 'building', '只有一部分：拿着它的调用方据此走老路')
  assert.ok(a.table.size.dirs < 1601, '关掉以后还接着读完了')
  assert.equal(await saved(), undefined, '半份不写盘')
  // 只有一部分，但查、核对、重建、touch 都不报错，也不把它重新跑起来
  assert.ok(Array.isArray(a.find('f1.txt')) && Array.isArray(a.glob(['**/*.txt'])))
  assert.ok((await a.list('', false))?.dirs.includes('old'))
  assert.deepEqual(await a.verify({ by: 'agent' }), { checked: 0, added: 0, removed: 0 })
  await a.build()
  await a.touch([path.join(big, 'old/d1/in/f1.txt')], 'panel')
  await stopped(a)

  // 建好写了盘，再开一份：正在读回时关掉
  const b = unit()
  await b.ready()
  await b.idle()
  const at = (await saved())!.verifiedAt
  assert.equal(b.status().watching, 'system')
  const c = unit()
  c.close()
  await stopped(c)

  // 通知漏了，核对完要重新盯：核对到一半关掉
  const d = b
  ;(d as unknown as { verifyLater(): void }).verifyLater()
  const r = d.catchUp('agent')
  assert.equal(d.state, 'verifying')
  d.close()
  await r
  await stopped(d)
  assert.equal(d.state, 'ready')
  assert.equal(d.verifiedAt, at, '没核对完不算核对过')
  assert.equal(d.find('f1.txt').length, 1, '关掉以后照样能查')

  // 读回来以后的那次核对也停
  const e = unit('verifying')
  await e.ready()
  await stopped(e)
  assert.equal(e.verifiedAt, at)

  // 停得快：每 500 个目录报一次进度，第一次报的时候停掉，后面的目录不再逐个 stat（手上那几个收尾时还各报一次 500）
  const stop = new AbortController()
  const steps: number[] = []
  await verifyTree(e.table, big, skipRule([], false), {
    signal: stop.signal,
    onProgress: (done) => {
      steps.push(done)
      stop.abort()
    },
  })
  assert.deepEqual([...new Set(steps)], [500, e.table.size.dirs], '停掉以后还接着核对')
})

test('关掉时正读到一半：不把半份写进盘，下次读回来核对能补全；删掉的不再写回来', async () => {
  const a = unit()
  await a.ready()
  await a.idle()
  // 先有一批没写盘的改动，再来一大批正在读的
  writeFileSync(path.join(big, 'old', 'one.txt'), '')
  await a.touch([path.join(big, 'old', 'one.txt')], 'panel')
  fill('new', 400)
  const t = a.touch([path.join(big, 'new')], 'panel')
  await until(() => a.has('new') === 'dir', '读到新目录这一层了')
  a.close()
  await t
  const b = unit()
  await b.ready()
  await b.idle()
  assert.equal(b.find('f399.txt').length, 2, '新目录底下的也找得到')
  assert.equal(b.find('one.txt').length, 1)

  // 有没写盘的改动时删掉
  writeFileSync(path.join(big, 'old', 'two.txt'), '')
  await b.touch([path.join(big, 'old', 'two.txt')], 'panel')
  await b.drop()
  await new Promise((r) => setTimeout(r, 200))
  assert.equal(await saved(), undefined, '删掉的索引又被写回来了')

  // 刚建好、正在写盘时删掉
  const c = unit()
  await until(() => c.state === 'ready', '建好了')
  await c.drop()
  await c.idle()
  await new Promise((r) => setTimeout(r, 200))
  assert.equal(await saved(), undefined, '正在写的那份又放回来了')

  // 清理全部：等正在写的收尾了才算停完，接着删目录才不会和它撞上
  await closeAll()
  project = { ...base, path: big } as never
  const { key } = (await projectIndex('p1'))!.units[0]
  const left = () => readdirSync(INDEX_DIR).filter((f) => f.startsWith(key))
  await until(() => left().length, '开始写盘了')
  await closeAll()
  assert.ok(!left().some((f) => f.endsWith('.tmp')), '停完以后还有没写完的')
})

test('Agent 等索引建立时改了排除目录：换成新的那份接着等，不在停掉的那份上等满时间', async () => {
  await closeAll()
  project = { ...base, path: big, searchExclude: ['new'] } as never
  const run = fileIndexRun({ projectId: 'p1', projectPath: big, workDir: big, exclude: ['new'] })
  const old = (await projectIndex('p1'))!
  const t0 = Date.now()
  const r = run({ action: 'find', query: 'f799.txt' })
  await until(() => old.units[0].progress || !old.building, '开始建了')
  project = { ...base, path: big, searchExclude: ['new', 'old/d0'] } as never
  await projectIndex('p1')
  assert.ok(old.closed)
  assert.match((await r).text, /old\/d799\/in\/f799\.txt/)
  assert.ok(Date.now() - t0 < 10_000, `等了 ${Date.now() - t0}ms`)
})
