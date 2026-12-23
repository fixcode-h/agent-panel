/**
 * 对话的实时推送（server/tasks/push/）：走页面事件流那一条连接，按登记编号分开推；
 * 断开就停掉全部循环，页面收得慢时合并成一包、途中的变化不丢，断线重连只补变了的。
 * 运行：npm run test:unit
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import { newTask, taskMessageRev } from '../../../shared/task.ts'
import { TaskMessage, TaskStep, type Task } from '../../../shared/schema.ts'
import { applyTaskPatch, type TaskMetaChange, type TaskPush } from '../../../shared/live/task-push.ts'
import { pageEventsApi } from '../../page-events.ts'
import type { TasksScope } from '../scope.ts'
import { createTaskPush } from './index.ts'
import { pushTask } from './source.ts'
import { openPage } from './test-kit.ts'

const at = '2026-10-01T02:00:00.000Z'
const msg = (id: string, text = id, tools: unknown[] = []) =>
  TaskMessage.parse({ id, role: 'agent', agentId: '', step: '', text, tools, at })

/** 只有推送用得到的那几样：正在跑的几个对话，和真的一样就地改 */
function setup(...ids: string[]) {
  const live = new Map<string, { task: Task; rev: number }>()
  for (const id of ids) {
    const task = { ...newTask({ projectId: '', mode: 'chat', prompt: id } as never, undefined, '', id), id } as Task
    task.messages = [msg('m1'), msg('m2')]
    live.set(id, { task, rev: 1 })
  }
  let reads = 0
  const store = { peek: async () => null, get: async () => null }
  const scope = {
    live,
    store,
    liveOf: async () => ({ state: 'running' }),
    withLive: async (t: Task) => (reads++, { ...t, live: { state: 'running' } }),
    bad: (c: { json: (x: unknown, n: number) => Response }, error: string) => c.json({ error }, 400),
  } as unknown as TasksScope
  /** 改一下对话：和执行器一样改完把 rev 加一 */
  const edit = (id: string, fn: (t: Task) => void) => {
    const e = live.get(id)!
    fn(e.task)
    e.rev++
  }
  return { scope, live, edit, reads: () => reads }
}

function server(scope: TasksScope) {
  const push = createTaskPush(scope)
  const page = pageEventsApi()
  const open = () =>
    openPage((path, init) =>
      path.startsWith('/app/') ? page.request(path.slice(4), init) : push.routes.request(path.slice(6), init),
    )
  return { push, open }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const full = (p: TaskPush | null) => (assert.equal(p?.kind, 'full'), p as Extract<TaskPush, { kind: 'full' }>)
const patch = (p: TaskPush | null) => (assert.equal(p?.kind, 'patch'), p as Extract<TaskPush, { kind: 'patch' }>)

test('一条连接同时看几个对话（含同一个对话两处）：各推各的，撤掉一个不影响别的，断开全部停', async () => {
  const { scope, edit, reads } = setup('a', 'b')
  const { push, open } = server(scope)
  const page = await open()
  await page.watch('a', 'w1')
  await page.watch('b', 'w2')
  await page.watch('a', 'w3')
  assert.equal(full(await page.push('w1')).task.id, 'a')
  assert.equal(full(await page.push('w2')).task.id, 'b')
  assert.equal(full(await page.push('w3')).task.id, 'a')

  edit('a', (t) => t.messages.push(msg('m3')))
  for (const sub of ['w1', 'w3']) {
    const p = patch(await page.push(sub))
    assert.deepEqual([p.messages.map((m) => m.id), p.total], [['m3'], 3], '只推新增的那条')
  }
  await page.unwatch('w1')
  edit('a', (t) => void (t.messages[2].text = '改过了'))
  assert.equal(patch(await page.push('w3')).messages[0].text, '改过了')
  assert.equal(await page.push('w1', 300), null, '撤掉的不再推')
  assert.equal(await page.push('w2', 100), null, '没变的对话不推')
  assert.equal(push.size(), 2)

  await page.close()
  assert.equal(push.size(), 0, '断开时全部停掉')
  await sleep(50)
  const n = reads()
  await sleep(500)
  assert.equal(reads(), n, '循环真的停了，不再读对话')
})

test('连接已经断了再登记：不起循环，告诉页面这条连接没了', async () => {
  const { scope } = setup('a')
  const { push, open } = server(scope)
  const page = await open()
  await page.close()
  assert.deepEqual(await page.watch('a'), { ok: false })
  assert.equal(push.size(), 0)
})

test('对话没了推 gone；读对话出错推 error，页面过一会儿自己重新登记', async () => {
  const { scope } = setup('a')
  const { push, open } = server(scope)
  const page = await open()
  await page.watch('nope')
  assert.equal((await page.push())?.kind, 'gone')
  scope.withLive = async () => {
    throw new Error('读不了')
  }
  await page.watch('a')
  assert.deepEqual(await page.push(), { kind: 'error', error: '读不了' })
  assert.equal(push.size(), 0, '停了的循环不留登记')
  await page.close()
})

test('页面收得慢：路上最多一个包，攒下的变化合成一包，发送途中改的也不丢', async () => {
  const { scope, edit } = setup('a')
  const sent: string[] = []
  let release: (() => void) | undefined
  const ac = new AbortController()
  // 数据要在 send 返回之前序列化好：消息是就地改的，和真的连接一样
  const done = pushTask(
    scope,
    'a',
    '',
    (p) => (sent.push(JSON.stringify(p)), new Promise<void>((r) => (release = r))),
    ac.signal,
  )
  while (!sent.length) await sleep(5)
  for (let i = 1; i <= 20; i++) {
    edit('a', (t) => void (t.messages[1].text = `第 ${i} 次`))
    await sleep(20)
  }
  assert.equal(sent.length, 1, '页面没收下之前不再算、不再发')
  release!()
  while (sent.length < 2) await sleep(5)
  const p = patch(JSON.parse(sent[1]) as TaskPush)
  assert.deepEqual([p.messages.map((m) => m.text), p.total], [['第 20 次'], 2])
  ac.abort()
  release!()
  await done
})

test('任务本身只推变了的：文字变时不带子任务和计划，子任务只带变了的那几个，合起来和对话一致', async () => {
  const { scope, live, edit } = setup('a')
  const { open } = server(scope)
  const step = (id: string, output = '') =>
    TaskStep.parse({ id, title: id, agentId: 'x', status: 'running', prompt: '要求'.repeat(500), output })
  edit('a', (t) => ((t.steps = [step('s1'), step('s2')]), (t.mergedAt = at)))
  const page = await open()
  await page.watch('a')
  // 页面手上那份：照网页的合法一包包合上去
  let view = full(await page.push()).task as Task
  /** 改一下、收一包、合上去，要和服务端现在的一模一样 */
  const after = async (fn: (t: Task) => void) => {
    edit('a', fn)
    const p = patch(await page.push())
    view = applyTaskPatch(view, p)
    assert.deepEqual(view, JSON.parse(JSON.stringify({ ...live.get('a')!.task, live: { state: 'running' } })))
    return p.change!
  }
  const steps = (c: TaskMetaChange) => c.steps.map((x) => x.id)

  let c = await after((t) => ((t.messages[1].text += '接着说'), (t.updatedAt = '2026-10-01T02:00:01.000Z')))
  assert.deepEqual([Object.keys(c.set), c.unset, steps(c)], [['updatedAt'], [], []])
  c = await after((t) => (delete t.mergedAt, void (t.steps[1].output = '做完了')))
  assert.deepEqual([Object.keys(c.set), c.unset, steps(c)], [[], ['mergedAt'], ['s2']])
  c = await after((t) => void t.steps.push(step('s3')))
  assert.deepEqual([Object.keys(c.set), steps(c)], [[], ['s3']])
  // 中间去掉一个：按 id 补不出「没了」，整份重发
  c = await after((t) => void t.steps.splice(0, 1))
  assert.deepEqual([Object.keys(c.set), steps(c)], [['steps'], []])

  // 断开期间字段去掉了、子任务变了：重新登记的第一包带整份任务，页面不会留着旧的
  edit('a', (t) => void (t.mergedAt = at))
  view = applyTaskPatch(view, patch(await page.push()))
  await page.unwatch()
  edit('a', (t) => (delete t.mergedAt, void (t.steps[0].output = '断开时做完的')))
  await page.watch('a', 'w2', taskMessageRev(live.get('a')!.task.messages))
  view = applyTaskPatch(view, patch(await page.push('w2')))
  assert.deepEqual([view.mergedAt, view.steps.map((x) => x.output)], [undefined, ['断开时做完的', '']])
  await page.close()
})

test('断线重连：前面的消息没变只补最后一条起的；断开期间前面那条变过就发整份', async () => {
  const run = { id: 't1', kind: 'run', label: 'npm test', input: 'npm test', output: '', running: true }
  const { scope, live, edit } = setup('a')
  const { open } = server(scope)
  edit('a', (t) => void (t.messages[0] = msg('m1', '跑一下', [run])))
  const rev = taskMessageRev(live.get('a')!.task.messages)
  const page = await open()
  edit('a', (t) => t.messages.push(msg('m3')))
  await page.watch('a', 'w1', rev)
  assert.deepEqual(
    patch(await page.push('w1')).messages.map((m) => m.id),
    ['m2', 'm3'],
  )
  // 断开期间前面那条里的命令跑完了：只看条数和最后一条的 id 会当成没变过，那一行一直转圈
  edit('a', (t) => void (t.messages[0].tools[0].running = false))
  await page.watch('a', 'w2', rev)
  assert.equal(full(await page.push('w2')).task.messages[0].tools[0].running, false)
  await page.close()
})
