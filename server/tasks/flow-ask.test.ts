/**
 * 工作流运行停下以后才回答「待你决定」（server/tasks/flow-ask.ts）：直接回答的不收、不标已回答，
 * 「再做一次」退回到提问的节点或发给发起它的对话，做不到时写清原因、问题还留着能答。
 * 走真的接口和存储，不起 CLI；跑完整流程的在界面检查 scripts/ui/02r-flow-ask.mjs。
 * 运行：npx tsx --test server/tasks/flow-ask.test.ts
 */
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import type { FlowRunPhase } from '../../shared/tasks/flow-schema.ts'

const dir = mkdtempSync(path.join(tmpdir(), 'flow-ask-'))
process.env.AGENT_PANEL_DATA = path.join(dir, 'data')

const { createTaskStore } = await import('./store.ts')
const { tasksApi } = await import('./index.ts')
const { flowAskAgain } = await import('./flow-ask.ts')
const { createFlowRuns } = await import('./flow-runs.ts')
const { closeFlow, newTask, planStalled } = await import('../../shared/task.ts')
const { FlowRun } = await import('../../shared/tasks/flow-schema.ts')
const { flowUnfinished, planTask } = await import('../../shared/flow/index.ts')
const { applyPlan, bindWait } = await import('../../shared/plan/index.ts')
const { askFirst } = await import('../../shared/plan/ask-first.ts')
const { AgentInput, TaskMessage, Workflow } = await import('../../shared/schema.ts')
const { namedWorkflow, runPaused } = await import('../../shared/flow/run.ts')
const { setLang } = await import('../../shared/i18n.ts')
setLang('zh')

const at = '2026-01-01T00:00:00.000Z'
const wf = Workflow.parse({
  id: 'wf',
  name: '规范开发',
  createdAt: at,
  updatedAt: at,
  mainAgentId: 'm',
  flows: [
    {
      id: 'main',
      name: '主流程',
      nodes: [
        { id: 'plan', title: '方案', agentId: 'm', instructions: '写方案。' },
        { id: 'impl', title: '实现', agentId: 'm', instructions: '实现。' },
      ],
      edges: [
        { id: 'e1', from: 'start', to: 'plan' },
        { id: 'e2', from: 'plan', to: 'impl' },
        { id: 'e3', from: 'impl', to: 'end' },
      ],
    },
  ],
})
// 本机没有的 CLI：发起它的对话真开了一轮也起不来，不会碰到开发机上装的
const agent = { ...AgentInput.parse({ name: '开发', cli: 'no-such-cli' }), id: 'm', createdAt: at, updatedAt: at }

const seed = createTaskStore()
const conv = (id: string, more: object = {}) =>
  seed.create({
    ...newTask({ projectId: 'p1', mode: 'agent', prompt: id } as never, undefined, '', id),
    id,
    status: 'done',
    title: `对话-${id}`,
    ...more,
  })
const ask = { questions: [{ question: '用哪种登录方式？', options: [{ label: '密码' }, { label: '短信' }] }] }
const asked = TaskMessage.parse({ id: 'q1', role: 'system', step: 'plan', text: '待你决定', at, flowAsk: ask })
const remember = { questions: [{ question: '要不要记住我？', options: [{ label: '要' }, { label: '不要' }] }] }
/** 一次停下的运行：两个节点都做完了，第一个留了一个问题 */
const run = (id: string, phase: FlowRunPhase, owner: string) => {
  const input = { projectId: 'p1', mode: 'workflow', prompt: '做一个登录页' } as never
  return seed.create({
    ...newTask(input, wf, at, id, [wf]),
    id,
    status: phase === 'failed' ? 'failed' : 'done',
    title: `运行-${id}`,
    steps: planTask(wf, 1).steps.map((s) => ({ ...s, status: 'done' as const })),
    flowRun: FlowRun.parse({ owner, workflowName: wf.name, kind: 'readonly', input: '做一个登录页', phase }),
    messages:
      id === 'pair' ? [asked, TaskMessage.parse({ ...asked, id: 'q2', step: 'impl', flowAsk: remember })] : [asked],
  })
}
await conv('boss')
await conv('other')
await conv('gone', { deletedAt: at })
await run('merged', 'done', 'boss')
await run('waiting', 'ready', 'boss')
await run('direct', 'done', '')
await run('orphan', 'done', 'gone')
await run('twice', 'done', 'boss')
await run('pair', 'done', 'other')
await run('late', 'done', 'boss')
// 用户暂停着的一次：第二个节点还没跑；发起它的对话计划里在等它
const paused = await run('ended', 'running', 'waiter')
await seed.update('ended', {
  ...paused,
  status: 'stopped',
  steps: paused.steps.map((s) => (s.nodeId === 'plan' ? s : { ...s, status: 'pending' as const })),
})
const waiter = await conv('waiter')
applyPlan(waiter, { steps: [{ title: '做登录页' }] })
bindWait(waiter, waiter.plans[0].steps[0].id, { kind: 'workflow', ref: 'ended', label: '登录页', at })
await seed.update('waiter', waiter)
/** 停在一半的一次：前一步做完、后一步没跑；owner 的计划里等着它，后面还要推送 */
const half = async (id: string, owner: string, more: object = {}) => {
  const tk = await run(id, 'running', owner)
  const steps = tk.steps.map((s) => (s.nodeId === 'plan' ? s : { ...s, status: 'pending' as const }))
  await seed.update(id, { ...tk, status: 'stopped', steps, flowRun: { ...tk.flowRun!, kind: 'change' }, ...more })
  if (!owner) return
  const c = await conv(owner)
  applyPlan(c, { steps: [{ title: '做登录页' }] }, at, 'push')
  bindWait(c, c.plans[0].steps[0].id, { kind: 'workflow', ref: id, label: '登录页' }, at)
  await seed.update(owner, c)
}
await half('inplace', 'pusher')
await half('branch', 'brancher', { worktree: { path: dir, branch: 'agent/x', base: 'dev', state: 'active' } })
await half('redo', 'redoer')
await run('ready', 'ready', 'boss')
await seed.flushAll()

let templates = [wf]
/** 运行接着跑之前要读角色：停在这里，看得到刚退回时的样子 */
let hold = false
const app = tasksApi({
  agents: { list: () => (hold ? new Promise(() => {}) : Promise.resolve([agent])), get: async () => agent },
  workflows: { list: async () => templates, get: async () => null },
  projectCategories: { list: async () => [], get: async () => null },
  projects: { list: async () => [], get: async (id: string) => ({ id, name: '项目', path: dir }) },
} as never)
const post = async (url: string, body: object) => {
  const r = await app.routes.request(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
  return { status: r.status, body: (await r.json()) as { error?: string; to?: string } }
}
const read = async (id: string) => (await app.get(id))!
const askOf = async (id: string) => (await read(id)).messages.find((m) => m.id === 'q1')!.flowAsk!
const again = (id: string) => post(`/${id}/flow-ask/q1/again`, { answers: ['短信'] })

test('运行已经结束时直接回答：不收，写清回答改不了结果、能怎么做；问题还是待回答', async () => {
  const r = await post('/merged/messages', { text: '回答：短信', flowAsk: 'q1' })
  assert.equal(r.status, 409)
  assert.match(r.body.error!, /已经结束，回答不会再改它的结果.*「再做一次」.*对话-boss/)
  assert.equal((await askOf('merged')).answer, undefined)
  assert.equal((await read('merged')).messages.length, 1, '运行里不多出一句「已经结束了」')
})

test('待合回的、直接运行跑完的：退回到提问的节点，带着选择重跑，之后的节点也改回待执行', async () => {
  hold = true
  for (const id of ['waiting', 'direct']) {
    const r = await again(id)
    assert.equal(r.body.to, 'rerun', r.body.error)
    const tk = await read(id)
    assert.equal(tk.flowRun!.phase, 'running')
    assert.deepEqual(
      tk.steps.map((s) => s.status),
      ['pending', 'pending'],
    )
    const back = tk.flowRun!.decisions.at(-1)!
    assert.deepEqual([back.node, back.kind], ['方案', 'back'])
    assert.match(back.text, /用哪种登录方式？\n→ 短信/)
    const f = await askOf(id)
    assert.deepEqual([f.redo, f.answer], ['rerun', '用哪种登录方式？\n→ 短信'])
  }
  hold = false
})

test('做不到的写清原因，问题还留着：发起它的对话已删除、运行记录已删除', async () => {
  const r = await again('orphan')
  assert.equal(r.status, 409)
  assert.match(r.body.error!, /发起它的对话已经删除.*新建一个对话/)
  assert.equal((await askOf('orphan')).answer, undefined)
  const lost = await again('no-such-run')
  assert.equal(lost.status, 404)
  assert.match(lost.body.error!, /记录已经删除.*新建一个对话/)
})

test('已经收下的：以用户的名义发给发起它的对话，点名原来的工作流；工作流删了就让它直接做', async () => {
  const r = await again('merged')
  assert.equal(r.body.to, 'owner', r.body.error)
  const said = async () => (await read('boss')).messages.filter((m) => m.role === 'user').at(-1)!
  assert.match((await said()).text, /^用工作流「规范开发」（id wf）做：\n做一个登录页[\s\S]*→ 短信/)
  assert.equal((await askOf('merged')).redo, 'owner')
  assert.equal((await read('merged')).flowRun!.phase, 'done', '原来那次的结果不动')

  const dup = await again('merged')
  assert.equal(dup.status, 409)
  assert.match(dup.body.error!, /已经回答过了/)

  templates = []
  assert.equal((await again('twice')).body.to, 'owner')
  assert.match((await said()).text, /已经删除，不用再起工作流/)
})

test('同一次运行留了两个问题：第二个补给发起它的对话，不再点名工作流让它另起一次；两个页面同时点只交一次', async () => {
  templates = [wf]
  const both = await Promise.all([again('pair'), again('pair')])
  assert.deepEqual(both.map((r) => r.status).sort(), [200, 409])
  const second = await post('/pair/flow-ask/q2/again', { answers: ['要'] })
  assert.equal(second.body.to, 'owner', second.body.error)
  const said = (await read('other')).messages.filter((m) => m.role === 'user').map((m) => m.text)
  const letters = said.filter((x) => x.includes('运行-pair'))
  assert.equal(letters.length, 2)
  assert.deepEqual(
    letters.map((x) => !!namedWorkflow(x)),
    [true, false],
  )
  // 第二封带着前一个选择：前面那次还没起时，合在一起只起一次
  for (const x of [/→ 要/, /→ 短信/, /list_workflows/, /message_workflow/]) assert.match(letters[1], x)
})

test('暂停以后点「结束流程」：运行记成终止，不再说「还没停」「可以继续」；发起它的对话收到信、计划里不再等它', async () => {
  const step = async () => (await read('waiter')).plans[0].steps[0]
  assert.equal((await step()).status, 'waiting')

  const r = await post('/ended/end-flow', {})
  assert.equal(r.status, 200, r.body.error)
  const tk = await read('ended')
  assert.equal(tk.flowRun!.phase, 'cancelled')
  assert.equal(flowUnfinished(tk, wf), false)
  assert.equal(runPaused(tk), false, '发起它的对话里不再列成「已暂停」、给「重启」')
  assert.match(tk.messages.at(-1)!.text, /你结束了这次运行.*从发起它的对话发起/)
  for (let i = 0; i < 100 && (await step()).status === 'waiting'; i++) await new Promise((ok) => setTimeout(ok, 20))
  // 标成「需要修复」的话，面板会一轮接一轮催它重做用户刚停掉的事
  assert.deepEqual([(await step()).status, (await step()).note], ['skipped', '用户结束了这次运行，没做完'])
  const heard = JSON.stringify(await read('waiter'))
  assert.match(heard, /已终止[\s\S]*用户点了「结束流程」/)

  const no = await post('/ended/messages', { text: '回答：短信', flowAsk: 'q1' })
  assert.match(no.body.error!, /已经终止，回答不会再改它的结果.*退回到「方案」重跑/)
})

test('发起它的对话那一轮刚失败、还在收尾：等它收完再发，不跟着那一轮一起丢；没发成写清是哪个对话、为什么，问题还能再答', async () => {
  const log: string[] = []
  const live = new Map([['boss', { task: { ...(await read('boss')), status: 'failed' }, done: Promise.resolve() }]])
  live.get('boss')!.done = new Promise<void>((r) => setTimeout(r, 20)).then(() => {
    live.delete('boss')
    log.push('收完')
  })
  const deps = { workflows: { list: async () => [wf] } }
  const wakeConv = async () => {
    log.push('发信')
    throw new Error('目录读不出来')
  }
  const r = await flowAskAgain({ store: seed, live, deps, wakeConv } as never, 'late', 'q1', ['短信'])
  assert.deepEqual(log, ['收完', '发信'])
  assert.deepEqual(r, { error: '没能发给发起它的对话「对话-boss」：目录读不出来', status: 409 })
  // 从写它的那份存储读：另一份从磁盘读，写盘合在一起晚一步，机器忙时会读到改回之前的
  const late = (await seed.get('late'))!.messages.find((m) => m.id === 'q1')!
  assert.equal(late.flowAsk!.answer, undefined)
})

test('结束以后父对话后面还要推送：停在先问用户、信里不叫它提交；用户发一句话就解除，不再卡住；重复结束的不收', async () => {
  const until = async (ok: () => Promise<boolean>) => {
    for (let i = 0; i < 100 && !(await ok()); i++) await new Promise((r) => setTimeout(r, 20))
  }
  const letter = async (id: string) =>
    (await read(id)).messages.map((m) => m.text).find((x) => x.startsWith('【工作流运行】')) ?? ''
  for (const id of ['inplace', 'branch']) assert.equal((await post(`/${id}/end-flow`, {})).status, 200)
  await until(async () => !!(await letter('pusher')) && !!(await letter('brancher')))
  const steps = async () => (await read('pusher')).plans[0].steps.map((s) => [s.wrapUp ?? s.title, s.status])
  assert.deepEqual(await steps(), [
    ['做登录页', 'waiting'],
    ['push', 'pending'],
  ])
  const idle = async () => ({ ...(await read('pusher')), working: false, status: 'done' as const })
  assert.ok(askFirst(await idle()))
  assert.equal(planStalled(await idle()), false)
  // 直接改在它目录里的，没有分支可留、也没有东西可放弃
  assert.match(await letter('pusher'), /没有独立分支[\s\S]*问过用户之前不要提交[\s\S]*推送、合并/)
  assert.doesNotMatch(await letter('pusher'), /discard|它自己的独立分支里/)
  assert.match(await letter('brancher'), /它自己的独立分支里[\s\S]*用户说不要了，才用 finish_workflow discard/)

  const twice = await post('/inplace/end-flow', {})
  assert.deepEqual([twice.status, twice.body.error], [409, '这次运行已经结束了'])
  assert.equal((await post('/late/end-flow', {})).status, 409)
  assert.match((await post('/ready/end-flow', {})).body.error!, /已经做完了/)
  assert.equal((await read('ready')).flowRun!.phase, 'ready')

  await until(async () => (await read('pusher')).status !== 'running')
  const said = await post('/pusher/messages', { text: '继续，把改好的推上去' })
  assert.equal(said.status, 200, said.body.error)
  await until(async () => !askFirst(await read('pusher')))
  assert.deepEqual(await steps(), [
    ['做登录页', 'skipped'],
    ['push', 'pending'],
  ])
  assert.equal(planStalled(await idle()), true, '后面的推送照常推')
})

test('结束以后父对话又把它退回重跑：计划那一步回到等待中，跑完才对得上', async () => {
  const live = new Map()
  // 接着跑之前要读角色：停在这里，看得到刚退回时的样子
  const deps = { agents: { list: () => new Promise(() => {}) } }
  const runs = createFlowRuns({ store: seed, live, deps, wakeTask: async () => {} } as never)
  const ended = (await seed.get('redo'))!
  closeFlow(ended, 'm1')
  await seed.update('redo', ended)
  await runs.afterTurn((await seed.get('redo'))!)
  const step = async () => (await seed.get('redoer'))!.plans[0].steps[0]
  assert.equal((await step()).note, '用户结束了这次运行，没做完')
  const owner = (await seed.get('redoer'))!
  const r = await runs.hostFor(() => owner, { id: 'p1', path: dir } as never).revise('redo', '实现', '换成短信登录')
  assert.ok(r.ok, r.info)
  const tk = (await seed.get('redo'))!
  assert.deepEqual([tk.flowRun!.phase, tk.flowClosed, tk.steps[1].status], ['running', undefined, 'pending'])
  assert.deepEqual([(await step()).status, (await step()).note], ['waiting', ''])
  assert.equal(askFirst((await seed.get('redoer'))!), undefined)
})
