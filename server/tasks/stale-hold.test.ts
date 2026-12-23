/**
 * 手里拿着的那份对话已经不是「现在」的了：卡住的执行被面板放弃（换了一份）、列表里取出来的一行过了一会儿才写回、
 * 要收口的对话中途又开跑、已经永久删除。这几种都不能丢别人写的，也不能把旧的结论写到正在跑的这一轮上。
 * 同一份对象的合并见 store-same.test.ts、slot.test.ts，接口的见 after-wait.test.ts。
 * 运行：npx tsx --test server/tasks/stale-hold.test.ts
 */
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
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
const { FlowRun } = await import('../../shared/tasks/flow-schema.ts')
const { TaskData, TaskMessage } = await import('../../shared/schema.ts')
const { setLang } = await import('../../shared/i18n.ts')
setLang('zh')

const at = '2026-01-01T00:00:00.000Z'
const msg = (id: string, role: 'user' | 'agent' = 'user') => TaskMessage.parse({ id, role, text: id, at })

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
        await r.store.updateMeta(kid.id, { title: '用户改的名字', pinned: true })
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
  await r.store.updateMeta(tk.id, { title: '用户改的名字' })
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
