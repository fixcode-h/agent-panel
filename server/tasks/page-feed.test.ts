/**
 * 全局事件流（server/tasks/page-feed.ts）：连上先给全部顶层对话的 live，之后只推变了的；
 * 列表指纹变了推 `tasks`；页面都断开后定时器停掉，不再空转。
 * 运行：npm run test:unit
 */
import assert from 'node:assert/strict'
import test, { mock } from 'node:test'
import { createTaskFeed } from './page-feed.ts'

const flush = () => new Promise((r) => setImmediate(r))
/** 列表指纹要看消息和子任务：补上空的 */
const row = <T extends object>(x: T) => ({ messages: [], steps: [], turnDoneAt: '', ...x })

test('全局事件流：首包全量 live，之后只推变化；列表变了推 tasks；断开后不再推', async () => {
  mock.timers.enable({ apis: ['setInterval', 'Date'], now: 1_000_000 })
  try {
    const tasks = [
      row({ id: 'a', title: 'A', status: 'running', updatedAt: '1' }),
      row({ id: 'b', title: 'B', status: 'done', updatedAt: '1' }),
      row({ id: 'c', title: 'C', status: 'running', updatedAt: '1', parentTaskId: 'a' }),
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
    assert.deepEqual(got, [['tasks', { minor: false }]], '列表变了让页面重新拉列表')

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

test('列表：只有更新时间变时约 3 秒才通知一次、最后一次不漏；状态、标题、新一轮、增删马上通知', async () => {
  mock.timers.enable({ apis: ['setInterval', 'Date'], now: 1_000_000 })
  try {
    const tasks = [row({ id: 'a', title: 'A', status: 'running', updatedAt: '0' })]
    const feed = createTaskFeed({
      store: { list: async () => tasks },
      live: new Map(),
      liveOf: async () => ({ state: 'running' }),
      pendingJobs: () => 0,
    } as never)
    const got: unknown[] = []
    const off = await feed(async (e, d) => void (e === 'tasks' && got.push(d)))
    const step = async (edit?: () => void) => {
      edit?.()
      mock.timers.tick(1000)
      await flush()
      return got.splice(0)
    }
    const touch = () => void (tasks[0].updatedAt += '1')
    const seen: unknown[][] = []
    for (let i = 0; i < 7; i++) seen.push(await step(touch))
    const [no, minor] = [[], [{ minor: true }]]
    assert.deepEqual(seen, [minor, no, no, minor, no, no, minor], '一直在输出')
    assert.deepEqual(await step(touch), no)
    assert.deepEqual([await step(), await step(), await step()], [no, minor, no], '停下来以后最后一次变化补上')

    const major = [{ minor: false }]
    assert.deepEqual(await step(() => (touch(), void (tasks[0].title = 'A2'))), major, '改名不等')
    assert.deepEqual(await step(() => (touch(), void (tasks[0].status = 'done'))), major, '状态变了不等')
    assert.deepEqual(await step(() => (touch(), void (tasks[0].turnDoneAt = '答完了'))), major, '说完一轮不等')
    assert.deepEqual(await step(() => void tasks.push(row({ ...tasks[0], id: 'b' }))), major, '新建不等')
    assert.deepEqual(await step(() => void tasks.pop()), major, '删除不等')
    off()
  } finally {
    mock.timers.reset()
  }
})

test('一个页面收得慢：不拖住别的页面，攒下的合成一批（live 取最新的，changed 的 key 并起来）', async () => {
  mock.timers.enable({ apis: ['setInterval', 'Date'], now: 1_000_000 })
  try {
    const tasks = [
      row({ id: 'a', title: 'A', status: 'running', updatedAt: '1' }),
      row({ id: 'k1', title: 'K1', status: 'running', updatedAt: '1', parentTaskId: 'a' }),
      row({ id: 'b', title: 'B', status: 'running', updatedAt: '1' }),
      row({ id: 'k2', title: 'K2', status: 'running', updatedAt: '1', parentTaskId: 'b' }),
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
    tasks[2].title = 'B 改名'
    await step()
    tasks[0].updatedAt = '9'
    for (let i = 0; i < 3; i++) await step()
    assert.equal(slow.length, 1, '没收下之前不再往这条连接上写')
    assert.equal(fast.length, 7, '别的页面照常每次都收到')
    stuck = false
    release()
    await flush()
    assert.deepEqual(slow.slice(1), [
      ['live', { a: { n: 2 }, b: { n: 3 } }],
      ['changed', { type: 'changed', what: 'children', keys: ['a', 'b'] }],
      // 改名那次被「只有更新时间变」的那次合进来，仍然要马上拉
      ['tasks', { minor: false }],
    ])
    for (const off of offs) off()
  } finally {
    mock.timers.reset()
  }
})

test('第一包还没收下时别的页面触发了比较：这中间变的补给它，状态和列表不停在连上之前', async () => {
  mock.timers.enable({ apis: ['setInterval', 'Date'], now: 1_000_000 })
  try {
    const tasks = [row({ id: 'a', title: 'A', status: 'running', updatedAt: '1' })]
    let state = 'running'
    const feed = createTaskFeed({
      store: { list: async () => tasks },
      live: new Map(),
      liveOf: async () => ({ state }),
      pendingJobs: () => 0,
    } as never)
    const first = await feed(async () => {})
    const got: [string, unknown][] = []
    let release = () => {}
    const late = feed(async (e, d) => {
      got.push([e, d])
      if (got.length === 1) await new Promise<void>((r) => (release = r))
    })
    await flush()
    assert.deepEqual(got.splice(1), [])
    state = 'idle'
    tasks[0].status = 'done'
    mock.timers.tick(1000)
    await flush()
    release()
    const off = await late
    await flush()
    assert.deepEqual(got.slice(1), [
      ['live', { a: { state: 'idle' } }],
      ['tasks', { minor: false }],
      ...['children', 'flow-runs', 'bugs'].map((what) => ['changed', { type: 'changed', what }]),
    ])

    // 中间没有比较过就不用补。别的页面在这时全断开（开满时后台的让出连接）：从这一份接着比，下一秒的变化不漏
    const again = feed(async (e, d) => {
      got.push([e, d])
      if (got.length === 1) await new Promise<void>((r) => (release = r))
    })
    got.length = 0
    await flush()
    first()
    off()
    release()
    const last = await again
    await flush()
    assert.deepEqual(got.splice(0), [['live', { a: { state: 'idle' } }]])
    state = 'running'
    mock.timers.tick(1000)
    await flush()
    assert.deepEqual(got, [['live', { a: { state: 'running' } }]])
    last()
  } finally {
    mock.timers.reset()
  }
})
