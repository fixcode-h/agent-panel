/**
 * 子对话一轮结束后的收口（children/turn-end.ts）：什么时候标完成、删独立分支，什么时候只上报。
 */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import type { Task } from '../../shared/schema.ts'
import { fakeEdit } from './store-test-kit.ts'

const dir = mkdtempSync(path.join(tmpdir(), 'agent-panel-turn-end-'))
process.env.AGENT_PANEL_DATA = path.join(dir, 'data')

const { newTask } = await import('../../shared/task.ts')
const { TaskMessage } = await import('../../shared/schema.ts')
const { Diagnosis } = await import('../../shared/bug/diagnosis-schema.ts')
const { createWorktree } = await import('../exec/worktree.ts')
const { createChildren } = await import('./children/index.ts')
const { childMerged } = await import('./merge/after-merge.ts')
const { finishChildStep } = await import('./merge/integrate.ts')
const { beginTurnChanges, endTurnChanges } = await import('../turn/changes.ts')

const repo = path.join(dir, 'repo')
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_')))
const git = (...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd: repo, env })
mkdirSync(repo)
git('init', '-q', '-b', 'dev')
git('commit', '-q', '--allow-empty', '-m', 'init')

/** 一个子对话和它要用到的作用域；told 是报给父对话的状态，released 是放掉认领的子对话 */
function rig(more: object) {
  const now = new Date().toISOString()
  const task: Task = {
    ...newTask({ projectId: 'p1', mode: 'chat', prompt: '改一下' } as never, undefined, '', 'kid'),
    id: 'kid',
    createdAt: now,
    updatedAt: now,
    parentTaskId: 'dad',
    status: 'done',
    ...more,
  }
  const told: string[] = []
  const released: string[] = []
  const live = new Map<string, object>()
  const sc = {
    live,
    store: {
      get: async (id: string) => (id === 'kid' ? task : null),
      update: async () => {},
      edit: fakeEdit((id) => (id === 'kid' ? task : null)),
      list: async () => [task, { id: 'dad' }],
    },
    deps: { projects: { get: async () => ({ id: 'p1', name: '项目', path: repo }) } },
    background: { list: () => [], stop: async () => {} },
    claims: { release: (_: string, id: string) => void released.push(id) },
    merging: new Set(),
    mergeNudged: new Set(['kid']),
    startQueue: new Set(),
    shuttingDown: false,
    childRecovering: () => false,
    releaseAfter: async () => {},
    childUnmerged: async () => false,
    parentTesting: () => false,
    pendingJobs: () => 0,
    stuckAfterNudge: () => false,
    keepDoneChild: async () => false,
    endLive: async (id: string) => void live.delete(id),
    peerOf: async () => undefined,
    taskDir: async () => repo,
    noteParent: async (...a: unknown[]) => void told.push((a[5] as { state: string }).state),
    alertOn: () => (e: Error) => void told.push(String(e.stack)),
  }
  const kids = createChildren(sc as never)
  Object.assign(sc, { advanceChildTo: kids.advanceChildTo })
  const until = async (ok: () => boolean) => {
    for (let i = 0; i < 200 && !ok(); i++) await new Promise((r) => setTimeout(r, 20))
  }
  return { task, sc, kids, told, released, live, until }
}

test('子对话刚开好独立分支、一行没改就执行失败：报失败，不当成已合回标完成，目录留着接着做', async () => {
  const wt = await createWorktree(repo, 'kid', '还没动手的')
  const x = rig({ worktree: wt, status: 'failed' })
  x.kids.settleChildTurn(x.task)
  await x.until(() => x.told.length > 0)
  assert.deepEqual(x.told, ['failed'])
  assert.ok(!x.task.resolved)
  assert.ok(existsSync(wt.path))
})

test('共用目录的子对话还在一轮里就被父对话收下：这一轮说完自动标完成、放掉认领；没收下的不会自己完成', async () => {
  const x = rig({ status: 'running', working: true, changes: [{ path: 'a.ts', status: 'M', add: 1, del: 0 }] })
  const entry = { task: x.task, rev: 0, done: Promise.resolve() }
  x.live.set('kid', entry)
  const r = await childMerged({ sc: x.sc } as never, 'kid', '已验收', { quiet: true })
  assert.equal(r, undefined, '还在一轮里：等它说完再收口')
  assert.ok(!x.task.resolved)

  x.task.working = false
  x.kids.settleChildTurn(x.task)
  await x.until(() => !!x.task.resolved)
  assert.equal(x.task.resolved, true)
  assert.equal(x.task.child?.accepted, undefined)
  assert.deepEqual(x.released, ['kid'])

  const y = rig({ changes: [{ path: 'a.ts', status: 'M', add: 1, del: 0 }] })
  y.kids.settleChildTurn(y.task)
  await y.until(() => y.told.length > 0)
  assert.equal(y.told.length, 1)
  assert.ok(!y.task.resolved)
})

test('共用目录的子对话被收下以后又动手改了、没再请收尾就停下：不凭上次验收标完成，提醒它再请父对话验收', async () => {
  const run = async (tool: object, early = false) => {
    const x = rig({ status: 'running', working: true, changes: [{ path: 'a.ts', status: 'M', add: 1, del: 0 }] })
    x.live.set('kid', { task: x.task, rev: 0, done: Promise.resolve() })
    const asked: string[] = []
    x.sc.mergeNudged.clear()
    Object.assign(x.sc.deps, { agents: { list: async () => [] } })
    Object.assign(x.sc, {
      sendToChild: async (_: string, __: string, text: string) => (asked.push(text), { ok: true }),
    })
    const say = () =>
      x.task.messages.push(TaskMessage.parse({ id: 'm1', role: 'agent', at: new Date().toISOString(), tools: [tool] }))
    if (early) say()
    await new Promise((r) => setTimeout(r, 5))
    await childMerged({ sc: x.sc } as never, 'kid', '已验收', { quiet: true })
    await new Promise((r) => setTimeout(r, 5))
    if (!early) say()
    x.task.working = false
    x.kids.settleChildTurn(x.task)
    await x.until(() => !!x.task.resolved || asked.length > 0 || x.told.length > 0)
    return { ...x, asked }
  }
  const again = await run({ kind: 'edit', label: 'a.ts' })
  assert.ok(!again.task.resolved, '以前直接标完成，又改的没人看')
  assert.equal(again.task.child?.accepted, undefined)
  assert.match(again.asked[0] ?? '', /还没请父对话验收/)
  // 验收之前改的、之后只跑了命令、改的是项目外面的临时文件、没改成的：照常收口
  for (const ok of [
    await run({ kind: 'edit', label: 'a.ts' }, true),
    await run({ kind: 'run', label: 'npm test' }),
    await run({ kind: 'edit', label: 'a.ts', failed: true }),
    await run({ kind: 'edit', label: path.join(tmpdir(), 'note.md') }),
  ]) {
    assert.equal(ok.task.resolved, true)
    assert.deepEqual(ok.asked, [])
  }
})

test('独立分支里没有改动、诊断流程还没走完就停下：报未完成，不自己标完成、不删目录；走到头的照常收口', async () => {
  const at = new Date().toISOString()
  const report = (over: object) =>
    ({ kind: 'report', diagnoses: [Diagnosis.parse({ version: 1, at, confirmed: true, ...over })] }) as Task['bug']
  // 根因刚确认，临时日志还没加（或已经删干净）：分支和原分支一样，看着就像合回去了
  const wt = await createWorktree(repo, 'bug', '查一半的')
  const x = rig({ worktree: wt, bug: report({ phase: 'cause', status: 'approved' }) })
  x.kids.settleChildTurn(x.task)
  await x.until(() => x.told.length > 0)
  assert.deepEqual(x.told, ['unfinished'])
  assert.ok(!x.task.resolved)
  assert.ok(existsSync(wt.path))

  // 查下来不用改代码、用户同意了：没有要合的，照旧自己收口
  const noFix = { kind: 'config', how: '把开关打开' }
  const y = rig({ worktree: wt, bug: report({ phase: 'cause', status: 'approved', noFix }) })
  y.kids.settleChildTurn(y.task)
  await y.until(() => !!y.task.resolved)
  assert.equal(y.task.resolved, true)
})

test('改动从没合回过、又被用户撤光的子对话又说了一轮：不当成合回了收口，也不催它收尾，告诉父对话在等它重做', async () => {
  const wt = await createWorktree(repo, 'redo', '撤光的')
  const at = new Date().toISOString()
  const turnChanges = { spans: [], files: [{ path: 'a.ts', add: 1, del: 0 }], revertedAt: '2026-12-01T00:00:00.000Z' }
  const x = rig({
    worktree: wt,
    messages: [
      TaskMessage.parse({ id: 'm1', role: 'agent', at: '2026-12-01T00:00:00.000Z', turnChanges }),
      TaskMessage.parse({ id: 'm2', role: 'agent', at, text: '当时是为了省一次请求' }),
    ],
  })
  x.sc.mergeNudged.clear()
  const letters: string[] = []
  Object.assign(x.sc, { noteParent: async (...a: unknown[]) => void letters.push(String(a[2])) })
  x.kids.settleChildTurn(x.task)
  await x.until(() => letters.length > 0)
  assert.match(letters[0], /改动被撤掉了，等它重做[\s\S]*要不要重做由你和用户定/)
  assert.ok(!x.task.resolved, '以前标成完成、删掉目录，排在它后面的跟着开始')
  // 说完以后留着的进程被回收：还是同一句，不再报一遍
  Object.assign(x.task, { status: 'stopped', stopReason: 'presence' })
  await x.kids.settleChildWorktree('kid')
  assert.equal(letters.length, 1)
  Object.assign(x.task, { status: 'done', stopReason: undefined })
  assert.ok(existsSync(wt.path))
  // 父对话这时来收尾：说清楚先不收，不当成交付过
  const r = await finishChildStep({ sc: x.sc, merging: new Set() } as never, { id: 'dad' } as Task, 'kid')
  assert.deepEqual([r.ok, x.task.resolved], [false, undefined])
  assert.match(r.info, /先不收：它的改动被用户全部撤掉了/)

  // 接着让它重做，刚说完：这一轮改了什么还在写（要问 git），等写完再判断
  const asked: string[] = []
  const sendToChild = async (...a: unknown[]) => (asked.push(String(a[2])), { ok: true })
  Object.assign(x.sc, { sendToChild, childUnmerged: async () => true })
  Object.assign(x.sc.deps, { agents: { list: async () => [] } })
  const tools = [{ kind: 'edit', label: 'a.ts' }]
  const m3 = TaskMessage.parse({ id: 'm3', role: 'agent', at: new Date().toISOString(), text: '重做好了', tools })
  await beginTurnChanges('kid', wt.path, [], false)
  writeFileSync(path.join(wt.path, 'a.ts'), '2\n')
  x.task.messages.push(m3)
  void endTurnChanges('kid', (c) => void (m3.turnChanges = c))
  x.kids.settleChildTurn(x.task)
  await x.until(() => asked.length > 0 || letters.length > 1)
  assert.match(asked[0] ?? '', /合回/)
  assert.equal(letters.length, 1, '以前没等记完，又报一遍「等它重做」，没有人再推它')
})

test('共用目录的子对话改了文件、提醒过还没请验收就停下：报未完成并说明原因，不报已完成；没改、撤光了的照常完成', async () => {
  writeFileSync(path.join(repo, 'left.ts'), '1\n')
  git('add', 'left.ts')
  git('commit', '-q', '-m', 'left')
  const baseRef = git('rev-parse', 'HEAD').toString().trim()
  const at = new Date().toISOString()
  const edited = TaskMessage.parse({ id: 'm1', role: 'agent', at, tools: [{ kind: 'edit', label: 'left.ts' }] })
  const stop = async (more: object) => {
    const x = rig({ baseRef, ...more })
    const letters: string[] = []
    const settled: unknown[] = []
    Object.assign(x.sc, {
      noteParent: async (...a: unknown[]) => {
        letters.push(String(a[2]))
        settled.push(a[4])
        x.told.push((a[5] as { state: string }).state)
      },
    })
    x.kids.settleChildTurn(x.task)
    await x.until(() => x.told.length > 0)
    return { ...x, letters, settled }
  }
  writeFileSync(path.join(repo, 'left.ts'), '2\n')
  const kid = await stop({ messages: [edited] })
  assert.deepEqual(kid.told, ['unfinished'], '以前报「已完成：交付完了」，其实没人看过')
  assert.match(kid.letters[0], /改了文件，还没请你验收/)
  assert.match(kid.letters[0], /send_to_conversation[\s\S]*finish_child/)
  assert.deepEqual(kid.settled, [undefined], '父计划里等它的那一步继续等')
  assert.ok(!kid.task.resolved)

  // 没动过文件的（别人在同一个目录里改了）、改了又撤光的：照常完成
  assert.deepEqual((await stop({ messages: [] })).told, ['done'])
  writeFileSync(path.join(repo, 'left.ts'), '1\n')
  assert.deepEqual((await stop({ messages: [edited] })).told, ['done'])
})
