/**
 * 全局事件流（server/tasks/page-feed.ts）：连上先给全部顶层对话的 live，之后只推变了的；
 * 列表指纹变了推 `tasks`；页面都断开后定时器停掉，不再空转。
 * 运行：npm run test:unit
 */
import assert from 'node:assert/strict'
import test, { mock } from 'node:test'
import { createTaskFeed } from './page-feed.ts'

const flush = () => new Promise((r) => setImmediate(r))

test('全局事件流：首包全量 live，之后只推变化；列表变了推 tasks；断开后不再推', async () => {
  mock.timers.enable({ apis: ['setInterval', 'Date'], now: 1_000_000 })
  try {
    const tasks = [
      { id: 'a', title: 'A', status: 'running', updatedAt: '1' },
      { id: 'b', title: 'B', status: 'done', updatedAt: '1' },
      { id: 'c', title: 'C', status: 'running', updatedAt: '1', parentTaskId: 'a' },
    ]
    const lives: Record<string, { state: string }> = { a: { state: 'running' }, b: { state: 'done' } }
    const scope = {
      store: { list: async () => tasks },
      live: new Map(),
      liveOf: async (t: { id: string }) => lives[t.id],
      pendingJobs: () => 0,
    }
    const feed = createTaskFeed(scope as never)
    const got: [string, unknown][] = []
    const detach = await feed(async (e, d) => void got.push([e, d]))
    // 子对话不在全局流里，只给顶层对话
    assert.deepEqual(got, [['live', { a: { state: 'running' }, b: { state: 'done' } }]])

    got.length = 0
    lives.a = { state: 'idle' }
    mock.timers.tick(1000)
    await flush()
    assert.deepEqual(got, [['live', { a: { state: 'idle' } }]], '只推变了的那个')

    got.length = 0
    tasks[1].title = 'B2'
    mock.timers.tick(1000)
    await flush()
    assert.deepEqual(got, [['tasks', {}]], '列表变了让页面重新拉列表')

    // 子对话变了：只通知它的父对话重取子对话列表；正在跑的子对话每次存盘都算变，3 秒内不重复通知，最后一次变化不漏
    got.length = 0
    tasks[2].updatedAt = '2'
    mock.timers.tick(1000)
    await flush()
    assert.deepEqual(got, [['changed', { type: 'changed', what: 'children', keys: ['a'] }]])
    got.length = 0
    tasks[2].updatedAt = '3'
    mock.timers.tick(1000)
    await flush()
    assert.deepEqual(got, [], '刚通知过，先攒着')
    mock.timers.tick(1000)
    await flush()
    mock.timers.tick(1000)
    await flush()
    assert.deepEqual(got, [['changed', { type: 'changed', what: 'children', keys: ['a'] }]], '到时候补上')

    got.length = 0
    detach()
    lives.b = { state: 'idle' }
    mock.timers.tick(5000)
    await flush()
    assert.deepEqual(got, [], '都断开后不再比较、不再推')
  } finally {
    mock.timers.reset()
  }
})

test('一个页面收得慢：不拖住别的页面，攒下的合成一批（live 取最新的，changed 的 key 并起来）', async () => {
  mock.timers.enable({ apis: ['setInterval', 'Date'], now: 1_000_000 })
  try {
    const tasks = [
      { id: 'a', title: 'A', status: 'running', updatedAt: '1' },
      { id: 'k1', title: 'K1', status: 'running', updatedAt: '1', parentTaskId: 'a' },
      { id: 'b', title: 'B', status: 'running', updatedAt: '1' },
      { id: 'k2', title: 'K2', status: 'running', updatedAt: '1', parentTaskId: 'b' },
    ]
    const lives: Record<string, { n: number }> = { a: { n: 0 }, b: { n: 0 } }
    const feed = createTaskFeed({
      store: { list: async () => tasks },
      live: new Map(),
      liveOf: async (t: { id: string }) => ({ ...lives[t.id] }),
      pendingJobs: () => 0,
    } as never)
    const fast: [string, unknown][] = []
    const slow: [string, unknown][] = []
    let stuck = false
    let release = () => {}
    const offs = [
      await feed(async (e, d) => {
        slow.push([e, d])
        if (stuck) await new Promise<void>((r) => (release = r))
      }),
      await feed(async (e, d) => void fast.push([e, d])),
    ]
    stuck = true
    slow.length = fast.length = 0
    const step = async () => {
      mock.timers.tick(1000)
      await flush()
    }
    lives.a = { n: 1 }
    await step()
    lives.a = { n: 2 }
    tasks[1].title = 'K1 改名'
    await step()
    lives.b = { n: 3 }
    tasks[3].title = 'K2 改名'
    await step()
    assert.equal(slow.length, 1, '没收下之前不再往这条连接上写')
    assert.equal(fast.length, 5, '别的页面照常每次都收到')
    stuck = false
    release()
    await flush()
    assert.deepEqual(slow.slice(1), [
      ['live', { a: { n: 2 }, b: { n: 3 } }],
      ['changed', { type: 'changed', what: 'children', keys: ['a', 'b'] }],
    ])
    for (const off of offs) off()
  } finally {
    mock.timers.reset()
  }
})
