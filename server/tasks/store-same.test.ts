/**
 * 同一个对话在内存里始终是同一份：几处代码各自「取出来、等一下、整份写回」，谁的改动都不能丢。
 * 以前每次写回都换一个新对象，拿着旧对象的那一处再写，就把中间别人写的（改名、置顶、子对话的回报、刚说的话）盖掉。
 * 运行：npx tsx --test server/tasks/store-same.test.ts
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import type { Task as TaskT, TaskMessage as MessageT } from '../../shared/schema.ts'

const DATA = mkdtempSync(path.join(tmpdir(), 'store-same-'))
process.env.AGENT_PANEL_DATA = DATA
const { createTaskStore, onTaskChange } = await import('./store.ts')
const { TaskData, TaskMessage } = await import('../../shared/schema.ts')

type Store = ReturnType<typeof createTaskStore>

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))
const msg = (id: string, role: MessageT['role'] = 'user', text = id) =>
  TaskMessage.parse({ id, role, text, at: '2026-01-01T00:00:00.000Z' })
const inbox = (text: string) => ({ from: 'x', title: text, text, at: '' })
const mk = (s: Store, over: Partial<TaskT> = {}) =>
  s.create(
    TaskData.parse({ projectId: '', title: '原标题', mode: 'chat', status: 'done', messages: [msg('u1')], ...over }),
  )
/** 内存里最多留 12 个完整对话：再建 13 个就把它挤出去 */
const evict = async (s: Store) => {
  for (let i = 0; i < 13; i++) await mk(s)
}
const get = async (s: Store, id: string) => (await s.get(id))!
/** 换一个存储再读：看到的是盘上的，不是内存里的 */
async function reread(s: Store, id: string) {
  await s.flushAll()
  return get(createTaskStore(), id)
}

/** 慢的那一处：取出来、等别的操作、把子对话的回报放进收件箱、整份写回 */
async function slow(s: Store, id: string, ms = 40) {
  const tk = await get(s, id)
  await wait(ms)
  tk.inbox.push(inbox('慢的那次'))
  await s.update(id, tk)
}

/** 慢的那一处等着的时候别处怎么写：每一种写法都不能丢，慢的那次也不能丢 */
const writers: [string, (s: Store, id: string) => Promise<unknown>][] = [
  [
    '就地改一次',
    async (s, id) => {
      const x = await get(s, id)
      x.title = '新标题'
      x.pinned = true
      await s.update(id, x)
    },
  ],
  [
    '就地改两次',
    async (s, id) => {
      let x = await get(s, id)
      x.pinned = true
      await s.update(id, x)
      x = await get(s, id)
      x.title = '新标题'
      await s.update(id, x)
    },
  ],
  [
    '就地改两次、数组整个换掉',
    async (s, id) => {
      let x = await get(s, id)
      x.pinned = true
      await s.update(id, x)
      x = await get(s, id)
      x.title = '新标题'
      x.messages = [...x.messages, msg('u2')]
      await s.update(id, x)
    },
  ],
  [
    '展开写两次',
    async (s, id) => {
      await s.update(id, { ...(await get(s, id)), title: '新标题' })
      await s.update(id, { ...(await get(s, id)), pinned: true })
    },
  ],
  ['只改几个字段', (s, id) => s.edit(id, { title: '新标题', pinned: true })],
  ['看着现在的样子只提交改动', (s, id) => s.edit(id, (x) => ({ title: '新标题', pinned: !x.pinned }))],
]

for (const evicted of [false, true])
  for (const [name, write] of writers)
    test(`取出来等着的时候别处写了：${name}${evicted ? '（中间被挤出内存）' : ''}，两边的改动都在`, async () => {
      const s = createTaskStore()
      const { id } = await mk(s)
      const back = slow(s, id)
      await wait(5)
      if (evicted) await evict(s)
      await write(s, id)
      await back
      for (const r of [await get(s, id), await reread(s, id)]) {
        assert.equal(r.title, '新标题')
        assert.equal(r.pinned, true)
        assert.deepEqual(
          r.inbox.map((x) => x.text),
          ['慢的那次'],
        )
        if (name.includes('数组'))
          assert.deepEqual(
            r.messages.map((m) => m.id),
            ['u1', 'u2'],
          )
      }
    })

for (const evicted of [false, true])
  test(`等完别的事再用 edit 写${evicted ? '（中间被挤出内存）' : ''}：等的时候改的名、置顶、说的话都在，手里只有一份拷贝也一样`, async () => {
    const s = createTaskStore()
    const { id } = await mk(s, { messages: [msg('u1'), msg('a1', 'agent')] })
    // 纠正过状态的（read.ts 的 idleTask）、展开过的就是这样一份拷贝：整份写回会把下面别人改的全盖掉
    const hand = { ...(await get(s, id)) }
    const back = (async () => {
      await wait(40)
      return s.edit(hand.id, (now) => ({
        inbox: [...now.inbox, inbox('慢的那次')],
        messages: [...now.messages.map((m) => (m.id === 'a1' ? { ...m, text: '改过的回复' } : m)), msg('a2', 'agent')],
      }))
    })()
    await wait(5)
    await s.edit(id, { title: '新标题' })
    await s.edit(id, (x) => ({ pinned: true, messages: [...x.messages, msg('u2')] }))
    if (evicted) await evict(s)
    assert.equal((await back)!.title, '新标题')
    for (const r of [await get(s, id), await reread(s, id)]) {
      assert.equal(r.title, '新标题')
      assert.equal(r.pinned, true)
      assert.equal(r.inbox.length, 1)
      assert.deepEqual(
        r.messages.map((m) => m.text),
        ['u1', '改过的回复', 'u2', 'a2'],
      )
    }
  })

test('edit：在内存里的调用完当场就改好；看过说不用改的不写；要等的回调、整份任务传不进来', async () => {
  const s = createTaskStore()
  const { id } = await mk(s, { pinned: true })
  const tk = await get(s, id)
  const saving = s.edit(id, () => ({ title: '当场', pinned: undefined }))
  assert.equal(tk.title, '当场')
  assert.equal(await saving, tk)
  assert.equal((await reread(s, id)).pinned, undefined)
  const at = tk.updatedAt
  await wait(2)
  assert.equal(await s.edit(id, () => null), null)
  assert.equal((await s.peek(id))!.updatedAt, at)
  assert.equal(await s.edit('没有这个', () => ({ title: 'x' })), null)
  const wrong = () => [
    // @ts-expect-error 等的时候别人又会改：要等的先等完，把结果带进来
    s.edit(id, async () => ({ title: 'x' })),
    // @ts-expect-error 整份交进来就又是整份写回了：只写改了的字段
    s.edit(id, (now) => ({ ...now, title: 'x' })),
    // @ts-expect-error 直接给字段时不读对话，消息要在回调里改
    s.edit(id, { messages: [] }),
  ]
  assert.equal(typeof wrong, 'function')
})

test('同时读同一个没在内存里的对话：拿到的是同一份，各自改了都不丢', async () => {
  const first = createTaskStore()
  const { id } = await mk(first)
  await first.flushAll()
  const s = createTaskStore()
  const [a, b] = await Promise.all([get(s, id), get(s, id)])
  a.title = '甲改的'
  b.pinned = true
  await s.update(id, a)
  await s.update(id, b)
  const r = await reread(s, id)
  assert.equal(r.title, '甲改的')
  assert.equal(r.pinned, true)
})

test('从盘上读对话的时候改了名：读回来的是改过的', async () => {
  const first = createTaskStore()
  const { id } = await mk(first)
  await first.flushAll()
  const s = createTaskStore()
  await s.list()
  const [got] = await Promise.all([get(s, id), s.edit(id, { title: '读的时候改的' })])
  assert.equal(got.title, '读的时候改的')
  got.pinned = true
  await s.update(id, got)
  assert.equal((await reread(s, id)).title, '读的时候改的')
})

test('读对话的时候它被删掉了：不能又读出来', async () => {
  const first = createTaskStore()
  const { id } = await mk(first)
  await first.flushAll()
  const s = createTaskStore()
  await s.list()
  const reading = s.get(id)
  await s.remove(id)
  assert.equal(await reading, null)
  assert.equal(await s.get(id), null)
})

test('清掉的字段不会又冒出来：写 undefined、去掉键、展开时少一个键，存盘和内存里都没有', async () => {
  const s = createTaskStore()
  const { id } = await mk(s, { stoppedJobs: [], stopReason: 'user', pinned: true } as Partial<TaskT>)
  const tk = await get(s, id)
  await s.update(id, tk)
  tk.stopReason = undefined
  delete (tk as Partial<TaskT>).stoppedJobs
  await s.update(id, tk)
  assert.equal(tk.stopReason, undefined)
  assert.ok(!('stoppedJobs' in (await get(s, id))))
  const { pinned: _, ...rest } = await get(s, id)
  await s.update(id, rest as TaskT)
  assert.ok(!('pinned' in (await get(s, id))), '内存里那一份也去掉了')
  await s.flushAll()
  const raw = JSON.parse(readFileSync(path.join(DATA, 'tasks', 'chats', `${id}.json`), 'utf8')) as Record<
    string,
    unknown
  >
  for (const k of ['stopReason', 'stoppedJobs', 'pinned']) assert.ok(!(k in raw), `${k} 还在文件里`)
})

test('拿列表里那份写回：它只带用户说的话，不能把整个对话盖成只剩用户消息', async () => {
  const s = createTaskStore()
  const { id } = await mk(s, { messages: [msg('u1'), msg('a1', 'agent'), msg('u2'), msg('a2', 'agent')] })
  for (const pick of [
    async () => (await s.list()).find((x) => x.id === id)!,
    async () => (await s.peek(id))!,
    async () => ({ ...(await s.peek(id))! }),
  ]) {
    await evict(s)
    const row = await pick()
    row.askUser = false
    await s.update(id, row)
    assert.equal((await get(s, id)).askUser, false)
    assert.deepEqual(
      (await reread(s, id)).messages.map((m) => m.id),
      ['u1', 'a1', 'u2', 'a2'],
    )
  }
})

test('写回以后拿到的还是手里那一份：接着改不用再取一次', async () => {
  const s = createTaskStore()
  const made = await mk(s)
  const tk = await get(s, made.id)
  assert.equal(tk, made)
  assert.equal(await s.update(tk.id, tk), tk)
  assert.equal(await s.update(tk.id, { ...tk, title: '展开写的' }), tk)
  assert.equal(tk.title, '展开写的')
  await evict(s)
  assert.equal(await get(s, tk.id), tk, '挤出内存以后，还有人拿着的那一份找得回来')
})

test('改动监听比的是上一次写回时的样子：就地改也认得出前后变了什么', async () => {
  const s = createTaskStore()
  const { id } = await mk(s)
  const seen: string[] = []
  const off = onTaskChange((old, now, next) => {
    if (next.id === id) seen.push(`${old?.status} ${old?.requests} → ${now.status} ${now.requests}`)
  })
  const tk = await get(s, id)
  tk.status = 'running'
  const first = s.update(id, tk)
  // 写盘还没完又变了：这个变化只能算在下一次头上，不然同一件事通知两遍
  tk.requests.push({ id: 'r1', kind: 'question' } as unknown as TaskT['requests'][number])
  await first
  await s.update(id, tk)
  off()
  assert.deepEqual(seen, ['done 0 → running 0', 'running 0 → running 1'])
})
