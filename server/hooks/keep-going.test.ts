/**
 * 结束前钩子认不认用户的放行和开关（server/hooks/keep-going.ts）：放行过的到用户下一次发话之前都不再拦，
 * 关掉的马上生效，子任务「交了结果再结束」不受影响。一轮结束后那几条提醒认同一个判断，见 server/tasks/let-stop.test.ts。
 * 运行：npm run test:unit
 */
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'

const dir = mkdtempSync(path.join(tmpdir(), 'agent-panel-keep-going-'))
process.env.AGENT_PANEL_DATA = dir
const { setLang } = await import('../../shared/i18n.ts')
const { Task, ProjectInput } = await import('../../shared/schema.ts')
const { hookOptions } = await import('./dispatch.ts')
const { overrideRequest } = await import('./overrides.ts')
const { setBuiltin } = await import('./store.ts')
const { replies } = await import('../exec/panel-requests.ts')
type TaskT = import('../../shared/schema.ts').Task
setLang('zh')

const project = { ...ProjectInput.parse({ name: 'p', path: dir }), id: 'p1' } as never
const at = '2026-12-01T00:00:00.000Z'
let n = 0
const mk = (over: Record<string, unknown> = {}): TaskT =>
  Task.parse({
    id: `k${++n}`,
    projectId: 'p1',
    title: 't',
    mode: 'chat',
    status: 'running',
    createdAt: at,
    updatedAt: at,
    messages: [{ id: 'u1', role: 'user', text: '改一处', at }],
    ...over,
  })
/** 装一次钩子：内置判断每次都要拦，看它被问了几次 */
async function hook(task: TaskT, helper = false) {
  let asked = 0
  const o = await hookOptions({
    task,
    project,
    agent: { id: 'a1', name: '执行', origin: '' },
    agents: [],
    cliId: 'claude',
    cwd: dir,
    call: {
      agentId: 'a1',
      prompt: '',
      sessionKey: 'a1',
      orch: { helper, coordinator: false },
      beforeEnd: async () => (asked++, { block: true, why: 'plan-open', reason: '【面板】你的计划才做了 1/3' }),
    } as never,
    mark: () => {},
  })
  return { end: () => o.beforeEnd!({}), asked: () => asked }
}
const answer = async (task: TaskT, always: boolean) => {
  const p = overrideRequest(
    { task, signal: new AbortController().signal, newId: () => `r${++n}`, changed: () => {} },
    { gate: 'keep-going', reason: '用户说先停在这里' },
  )
  const req = task.requests.at(-1)!
  replies.get(req.id)!({ allow: true, ...(always && { always: true }) })
  return { ...(await p), detail: req.detail }
}

test('放行「这一次」：再结束几次都不拦；用户再发话就恢复。卡片上写清管到什么时候', async () => {
  const task = mk()
  const h = await hook(task)
  assert.equal((await h.end()).block, true)
  const r = await answer(task, false)
  assert.equal(r.ok, true)
  assert.match(r.info, /到用户下一次发话之前/)
  assert.match(r.info, /直接结束这一轮/)
  assert.match(r.detail, /放行到你下一次发话/)
  // 放行后它又被后台结果叫起来几轮：每次结束都放行，也不再进内置判断（不记次数）
  for (let i = 0; i < 3; i++) assert.deepEqual(await h.end(), { block: false, why: 'override' })
  assert.equal(h.asked(), 1)
  task.messages.push({ ...task.messages[0], id: 'u2', text: '接着做', at: new Date(Date.now() + 1000).toISOString() })
  assert.equal((await h.end()).block, true)
})

test('本对话不再询问：用户再发话也不拦', async () => {
  const task = mk()
  const h = await hook(task)
  await h.end()
  const r = await answer(task, true)
  assert.match(r.info, /之后都不再拦/)
  task.messages.push({ ...task.messages[0], id: 'u2', text: '接着做', at: new Date(Date.now() + 1000).toISOString() })
  assert.deepEqual(await h.end(), { block: false, why: 'override' })
})

test('放行以后改完没验证的门禁也不拦：用户就是要它现在结束', async () => {
  const task = mk({
    messages: [
      { id: 'u1', role: 'user', text: '改一处', at },
      { id: 'a1', role: 'agent', text: '', at, tools: [{ kind: 'edit', name: 'Edit', label: 'a.ts', path: 'a.ts' }] },
    ],
  })
  const h = await hook(task)
  assert.equal((await h.end()).why, 'plan-open')
  await answer(task, false)
  assert.deepEqual(await h.end(), { block: false, why: 'override' })
})

test('一轮跑到一半在设置里关掉：马上不拦，原因写成开关关着', async () => {
  const h = await hook(mk())
  await setBuiltin('keep-going', false)
  assert.deepEqual(await h.end(), { block: false, why: 'builtin-off' })
  await setBuiltin('keep-going', true)
  assert.equal((await h.end()).block, true)
})

test('对话放行了，它派出的子任务没交结果照样拦', async () => {
  const task = mk()
  await (await hook(task)).end()
  await answer(task, false)
  assert.equal((await (await hook(task, true)).end()).block, true)
})
