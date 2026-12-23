/**
 * 归档要先停后台命令、等它们退出；等的时候对话又开始执行的不归档，否则它在列表外面自己跑，用户看不到。
 * 运行：npx tsx --test server/tasks/archive.test.ts
 */
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import type { Task as TaskT } from '../../shared/schema.ts'
import type { TasksScope } from './scope.ts'
import type { Live } from './types.ts'

process.env.AGENT_PANEL_DATA = mkdtempSync(path.join(tmpdir(), 'agent-panel-archive-'))
const { createTaskStore } = await import('./store.ts')
const { createSlots } = await import('./slot.ts')
const { autoArchive } = await import('./archive.ts')
const { patchRoute } = await import('./routes/actions/patch.ts')
const { createClaims } = await import('../claims.ts')
const { updateSettings } = await import('../settings.ts')
const { TaskData } = await import('../../shared/schema.ts')
const { setLang } = await import('../../shared/i18n.ts')
setLang('zh')

const old = '2026-01-01T00:00:00.000Z'

/** during：停这个对话的后台命令时发生的事 */
function rig() {
  const store = createTaskStore()
  const live = new Map<string, Live>()
  const slots = createSlots(live, store)
  const during = new Map<string, () => Promise<void> | void>()
  const stopped: string[] = []
  const s = {
    live,
    store,
    ...slots,
    startQueue: new Set<string>(),
    claims: createClaims(),
    endBackground: async (id: string) => void (await during.get(id)?.()),
    stopTask: (id: string) => void stopped.push(id),
    closeChildren: async () => {},
    bad: (c: { json: (x: unknown, n: number) => Response }, error: string, n = 400) => c.json({ error }, n),
  } as unknown as TasksScope
  const conv = async (over: Partial<TaskT> = {}) => {
    const t = await store.create(
      TaskData.parse({ projectId: '', title: '旧对话', mode: 'chat', status: 'done', ...over }),
    )
    await store.updateMeta(t.id, { updatedAt: old }, { keepUpdatedAt: true })
    return t.id
  }
  /** 用户又发了一条：占到执行位、开始执行 */
  const talk = async (id: string, over: Partial<TaskT> = {}) => {
    const { value } = s.reserve((await store.get(id))!)
    Object.assign(value.task, over)
    return value
  }
  const archived = async (id: string) => !!(await store.get(id))!.archived
  const patch = async (id: string) => {
    const r = await patchRoute(s).request(`/${id}`, { method: 'PATCH', body: JSON.stringify({ archived: true }) })
    return { status: r.status, error: ((await r.json()) as { error?: string }).error }
  }
  return { s, conv, talk, during, archived, patch, stopped }
}

test('手动归档：停后台命令时又开始执行的不归档，说清原因；只是预热起来的照样归档、进程收掉', async () => {
  const r = rig()
  const busy = await r.conv()
  // 刚占到执行位、还没标成在回复：也算在执行
  r.during.set(busy, async () => void (await r.talk(busy)))
  const no = await r.patch(busy)
  assert.equal(no.status, 409)
  assert.match(no.error!, /又开始执行了，没有归档/)
  assert.equal(await r.archived(busy), false)
  assert.equal((await r.patch(busy)).status, 409, '已经在执行的照旧拦下')

  const warm = await r.conv()
  r.during.set(warm, async () => void (await r.talk(warm, { prewarming: true })))
  assert.equal((await r.patch(warm)).status, 200)
  assert.equal(await r.archived(warm), true)
  assert.deepEqual(r.stopped, [warm])
})

test('自动归档：停的时候又开始执行的、排队等归档时刚用过的都跳过，别的照常归档', async () => {
  const r = rig()
  await updateSettings((cur) => ({ ...cur, autoArchiveDays: 30 }))
  const [a, b, c, d] = [await r.conv(), await r.conv(), await r.conv(), await r.conv()]
  const kid = await r.conv({ parentTaskId: d })
  r.during.set(a, async () => {
    await r.talk(a)
    // 等 a 的时候，用户在 b 里聊了一轮、已经结束了
    await r.s.store.updateMeta(b, { title: '刚用过' })
  })
  r.during.set(d, async () => void (await r.talk(kid)))
  await autoArchive(r.s)
  assert.deepEqual(await Promise.all([a, b, c, d].map(r.archived)), [false, false, true, false])
})
