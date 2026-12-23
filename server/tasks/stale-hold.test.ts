/**
 * 手里拿着的那份对话已经不是「现在」的了：卡住的执行被面板放弃（换了一份）、列表里取出来的一行过了一会儿才写回、
 * 要收口的对话中途又开跑、已经永久删除。这几种都不能丢别人写的，也不能把旧的结论写到正在跑的这一轮上。
 * 同一份对象的合并见 store-same.test.ts、slot.test.ts，接口的见 after-wait.test.ts。
 * 运行：npx tsx --test server/tasks/stale-hold.test.ts
 */
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import type { Task as TaskT } from '../../shared/schema.ts'
import type { TasksScope } from './scope.ts'
import type { Live } from './types.ts'

process.env.AGENT_PANEL_DATA = mkdtempSync(path.join(tmpdir(), 'stale-hold-'))
const { createTaskStore } = await import('./store.ts')
const { createSlots } = await import('./slot.ts')
const { createChildMessages } = await import('./child-messages.ts')
const { parentRequestBuild } = await import('./merge/build.ts')
const { createFlowRuns } = await import('./flow-runs.ts')
const { createTestRuns } = await import('./test-runs.ts')
const { childMerged } = await import('./merge/after-merge.ts')
const { createJobs } = await import('./jobs.ts')
const { applyDecision } = await import('./diagnosis-decide.ts')
const { cancelUserActions } = await import('./user-actions.ts')
const { armArrival } = await import('./user-arrival.ts')
const { stopPlugin, syncRuntime } = await import('../plugins/runtime.ts')
const { Diagnosis } = await import('../../shared/bug/diagnosis-schema.ts')
const { TaskPlan } = await import('../../shared/plan/schema.ts')
const { steers } = await import('../exec/steering.ts')
const { FlowRun } = await import('../../shared/tasks/flow-schema.ts')
const { TaskData, TaskMessage } = await import('../../shared/schema.ts')
const { setLang } = await import('../../shared/i18n.ts')
setLang('zh')

const at = '2026-01-01T00:00:00.000Z'
const msg = (id: string, role: 'user' | 'agent' = 'user') => TaskMessage.parse({ id, role, text: id, at })

/** 一份计划，唯一的一步在等某个结果（后台命令、用户操作） */
const waitingPlan = (kind: 'background' | 'user', ref: string) =>
  TaskPlan.parse({
    id: 'plan-1',
    createdAt: at,
    steps: [{ id: 's1', title: '等结果', status: 'waiting', waits: [{ kind, ref }] }],
  })

function rig() {
  const store = createTaskStore()
  const live = new Map<string, Live>()
  const slots = createSlots(live, store)
  const mk = (over: Partial<TaskT> = {}) =>
    store.create(
      TaskData.parse({ projectId: 'p', title: '原标题', mode: 'chat', status: 'done', messages: [msg('u1')], ...over }),
    )
  const get = async (id: string) => (await store.get(id))!
  /** 面板放弃卡住的那一轮，和 keepalive.ts 的 abandonLive 同样的几步 */
  const abandon = async (entry: Live) => {
    const kept = store.detach(entry.task)
    Object.assign(kept, { status: 'stopped', working: false })
    slots.release(entry)
    await store.update(kept.id, kept)
  }
  return { store, live, mk, get, abandon, ...slots }
}

test('子对话回报父对话的时候，父对话卡住的那一轮被放弃：回报照样进收件箱', async () => {
  const r = rig()
  const parent = await r.mk()
  const kid = await r.mk({ parentTaskId: parent.id, title: '子对话' })
  const { value: entry } = r.reserve(await r.get(parent.id))
  Object.assign(entry.task, { status: 'running', working: false })
  const { noteParent } = createChildMessages({
    store: r.store,
    live: r.live,
    planKids: async () => [],
    holdWake: async () => undefined,
    alertOn: () => () => {},
    // 交给它要等这一轮收完，等的时候面板放弃了这一轮
    wakeConv: async () => {
      await r.abandon(entry)
      throw new Error('没能送达')
    },
  } as unknown as TasksScope)
  await noteParent(parent.id, kid, '子对话的结果', undefined, undefined, undefined, undefined, undefined, true)
  const now = await r.get(parent.id)
  assert.deepEqual(
    now.inbox.map((x) => x.text),
    ['子对话的结果'],
  )
  assert.ok(now.messages.some((m) => m.text === '子对话的结果'))
  assert.equal(now.status, 'stopped')
})

test('父对话申请编译的时候给子对话改了名：编译记录记上，改名还在', async () => {
  const r = rig()
  const parent = await r.mk()
  const kid = await r.mk({
    parentTaskId: parent.id,
    child: { buildAsk: { state: 'asked', at, note: '改了 a.cpp', sig: 's', jobs: [], info: '' } } as never,
    changes: [{ path: 'Source/a.cpp', add: 1, del: 0 }] as never,
  })
  const res = await parentRequestBuild(
    {
      store: r.store,
      live: r.live,
      deps: { projects: { get: async () => null } },
      taskDir: async () => {
        await r.store.edit(kid.id, { title: '用户改的名字', pinned: true })
        return '/tmp'
      },
      background: { occupants: () => [], start: () => ({ ok: true, id: 'job-1' }) },
    } as unknown as TasksScope,
    parent,
    { testSteps: [] } as never,
    '编译',
    [],
    { name: '编译', command: 'make', cwd: '/tmp' },
  )
  assert.equal(res.ok, true, res.info)
  const now = await r.get(kid.id)
  assert.equal(now.child?.buildAsk?.state, 'building')
  assert.equal(now.title, '用户改的名字')
  assert.equal(now.pinned, true)
})

test('子对话合回了、把结果交给它的时候它卡住的那一轮被放弃：合回标记照样记上，接着收口', async () => {
  const r = rig()
  const parent = await r.mk()
  const kid = await r.mk({
    parentTaskId: parent.id,
    child: { wrapRequest: { state: 'merging', at, note: '', info: '' } } as never,
  })
  const { value: entry } = r.reserve(await r.get(kid.id))
  Object.assign(entry.task, { status: 'running', working: true })
  // 插话要等 CLI 收下：等的时候面板放弃了这一轮，话也没收下
  const steer = async () => (await r.abandon(entry), false)
  steers.set(kid.id, new Set([{ step: '', agentId: '', steer, accepted: () => {} }]))
  const advanced: string[] = []
  const sc = {
    store: r.store,
    live: r.live,
    releaseAfter: async () => {},
    advanceChildTo: async (id: string) => (advanced.push(id), { holds: [], info: '' }),
  } as unknown as TasksScope
  await childMerged({ sc } as never, kid.id, '已合回原分支', { quiet: true })
  steers.delete(kid.id)
  const now = await r.get(kid.id)
  assert.ok(now.mergedAt, '记成合回了')
  assert.equal(now.child?.wrapRequest, undefined)
  assert.ok(now.messages.some((m) => m.text === '已合回原分支'))
  assert.deepEqual(advanced, [kid.id], '那一轮已经没了：现在就收口，不等它结束')
})

test('合回之后要等父对话跑测试，读项目设置的时候子对话那一轮被放弃：照样记成在等测试', async () => {
  const r = rig()
  const parent = await r.mk()
  const kid = await r.mk({
    parentTaskId: parent.id,
    child: { wrapRequest: { state: 'merging', at, note: '', info: '' } } as never,
  })
  const { value: entry } = r.reserve(await r.get(kid.id))
  await r.abandon(entry)
  const queued: string[] = []
  const runs = createTestRuns({
    store: r.store,
    live: r.live,
    deps: { projects: { get: async () => null } },
    background: { start: (x: { name: string }) => (queued.push(x.name), { ok: true, id: 'job-1' }) },
    taskDir: async () => '/tmp',
  } as unknown as TasksScope)
  const step = { id: 's1', name: '全量单测', command: 'npm test', cwd: '', timeoutSec: 0, env: [] }
  await runs.startParentTests(entry.task, [step as never])
  assert.equal((await r.get(kid.id)).child?.wrapRequest?.state, 'testing')
  await new Promise((done) => setTimeout(done, 20))
  assert.equal(queued.length, 1)
})

test('永久删除以后，卡住的那一轮才被放弃、又有人占执行位：不会又读得出来', async () => {
  const r = rig()
  const tk = await r.mk()
  const { value: entry } = r.reserve(await r.get(tk.id))
  await r.store.remove(tk.id)
  await r.abandon(entry)
  assert.equal(await r.store.get(tk.id), null)
  r.reserve(tk)
  assert.equal(await r.store.get(tk.id), null)
  assert.equal(r.store.known(tk.id), null)
})

test('放弃之前就取出了对话、放弃之后才占执行位：接着现在的那份跑，不把作废那份的旧内容盖回来', async () => {
  const r = rig()
  const tk = await r.mk()
  const early = await r.get(tk.id)
  const { value: entry } = r.reserve(early)
  Object.assign(entry.task, { status: 'running', working: true })
  await r.abandon(entry)
  await r.store.edit(tk.id, { title: '用户改的名字' })
  const { value: next } = r.reserve(early)
  assert.equal(next.task, await r.get(tk.id))
  assert.equal(next.task.title, '用户改的名字')
  assert.equal(next.task.status, 'stopped')
})

test('工作流运行失败、给父对话写信的时候又接着跑了：信照失败写，也不把后来那次记成已经来过信', async () => {
  const r = rig()
  const owner = await r.mk()
  const run = await r.mk({ mode: 'workflow', flowRun: FlowRun.parse({ owner: owner.id, phase: 'failed' }) })
  const letters: string[] = []
  const flows = createFlowRuns({
    live: r.live,
    store: {
      ...r.store,
      get: async (id: string) => {
        const tk = await r.store.get(id)
        // 引擎接着跑时做的事：阶段改成执行中
        if (id === owner.id) run.flowRun!.phase = 'running'
        return tk
      },
    },
    wakeTask: async (_id: string, _from: unknown, text: string) => void letters.push(text),
  } as unknown as TasksScope)
  await flows.afterTurn(run)
  assert.equal(letters.length, 1)
  assert.match(letters[0], /失败/)
  assert.equal(run.flowRun!.told, '')
})

test('后台命令跑完、记它的耗时的时候那一轮被放弃：等它的那一步照样标完成', async () => {
  const r = rig()
  const tk = await r.mk()
  const { value: entry } = r.reserve(await r.get(tk.id))
  Object.assign(entry.task, { status: 'running', working: true })
  const pushed: string[] = []
  const arrived = new Promise<void>((done) => {
    const { background } = createJobs({
      store: r.store,
      live: r.live,
      // 不让它做重启后的恢复：和这条用例无关
      ready: new Promise(() => {}),
      parentTests: { finishJob: async () => false },
      recordSelfTestRun: () => r.abandon(entry),
      alertOn: () => () => {},
      wakeConv: async (_id: string, text: string) => (pushed.push(text), done(), 'turn'),
    } as unknown as TasksScope)
    const job = background.start({
      taskId: tk.id,
      name: '单测',
      command: 'node -e 0',
      cwd: '',
      root: tmpdir(),
      exclusive: false,
    })
    assert.ok(job.ok && job.id)
    entry.task.plans = [waitingPlan('background', job.id)]
  })
  await arrived
  const now = await r.get(tk.id)
  assert.equal(now.status, 'stopped')
  assert.equal(now.plans[0].steps[0].status, 'done')
  assert.match(pushed[0], /等结果/)
})

test('用户同意诊断报告、查工作目录的时候那一轮被放弃：同意照样记上', async () => {
  const r = rig()
  const tk = await r.mk({
    bug: {
      kind: 'report',
      diagnoses: [Diagnosis.parse({ version: 1, at, phase: 'cause', status: 'pending' })],
    } as never,
  })
  const { value: entry } = r.reserve(await r.get(tk.id))
  const res = await applyDecision(
    { store: r.store, taskDir: async () => (await r.abandon(entry), '') } as unknown as TasksScope,
    entry.task,
    entry,
    1,
    { approve: true, notes: [], overall: '', drop: [], revertFix: false },
  )
  assert.ok(res.ok)
  const now = await r.get(tk.id)
  assert.equal(now.bug?.diagnoses?.[0].status, 'approved')
  assert.equal(res.task, now, '返回给页面的也是现在这份')
})

test('停止对话撤掉等用户做的事、等插件停下的时候那一轮被放弃：计划里等它的那一步照样收口', async () => {
  const r = rig()
  const dir = mkdtempSync(path.join(tmpdir(), 'stale-hold-plugin-'))
  writeFileSync(
    path.join(dir, 'server.mjs'),
    `export default () => ({ arrival: { by: 'demo', watch: async () => ({ stop: () => globalThis.staleHoldStop() }) } })`,
  )
  const manifest = { id: 'demo-arrival', name: '到达判断', version: '1.0.0', api: 22, server: 'server.mjs' }
  await syncRuntime(
    [{ dir, installedAt: 'x', manifest } as never],
    () => true,
    () => ({}) as never,
  )
  const tk = await r.mk({
    plans: [waitingPlan('user', 'a1')],
    userActions: [
      { id: 'a1', title: '进到玩法点', at, status: 'waiting', until: { by: 'demo' }, collect: { kind: 'confirm' } },
    ] as never,
  })
  const { value: entry } = r.reserve(await r.get(tk.id))
  const sc = {
    store: r.store,
    live: r.live,
    deps: { projects: { get: async () => ({ id: 'p', path: dir }) } },
  } as unknown as TasksScope
  await armArrival(sc, tk.id)
  let stopped = 0
  Object.assign(globalThis, { staleHoldStop: async () => (stopped++, r.abandon(entry)) })
  await cancelUserActions(sc, tk.id)
  await stopPlugin('demo-arrival')
  assert.equal(stopped, 1, '真的等过插件停下')
  const now = await r.get(tk.id)
  assert.equal(now.userActions?.[0].status, 'cancelled')
  assert.notEqual(now.plans[0].steps[0].status, 'waiting')
})
