/**
 * 用户结束了一次工作流运行、计划停在「先问用户」以后（shared/plan/ask-first.ts）：哪些新一轮算用户发了话、哪些不算。
 * 走真的接口和存储；CLI 指到不存在的命令，每一轮都起不来，只看计划。运行：npx tsx --test server/tasks/ask-first.test.ts
 */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import type { Task } from '../../shared/schema.ts'

const dir = mkdtempSync(path.join(tmpdir(), 'agent-panel-ask-first-'))
const data = path.join(dir, 'data')
const proj = path.join(dir, 'proj')
process.env.AGENT_PANEL_DATA = data
for (const d of [data, proj]) mkdirSync(d)
writeFileSync(
  path.join(data, 'settings.json'),
  JSON.stringify({
    clis: Object.fromEntries(
      ['claude', 'commandcode'].map((id) => [id, { enabled: true, command: path.join(dir, `no-such-${id}`) }]),
    ),
  }),
)
execFileSync('git', ['init', '-q'], { cwd: proj })
// 工作区里有一处没提交的改动：「审查改动」才有东西可审
writeFileSync(path.join(proj, 'a.txt'), '改了\n')

const { createTaskStore } = await import('./store.ts')
const { tasksApi } = await import('./index.ts')
const { createRun } = await import('./run.ts')
const { flushHeld, waitChat } = await import('../exec/steering.ts')
const { forgetPresence } = await import('../presence.ts')
const { newTask, planStalled } = await import('../../shared/task.ts')
const { applyPlan, bindWait, settleWait } = await import('../../shared/plan/index.ts')
const { askFirst, justHeard } = await import('../../shared/plan/ask-first.ts')
const { stopReleased, releaseStop } = await import('../../shared/grants/store.ts')
const { AgentInput } = await import('../../shared/schema.ts')
const { setLang } = await import('../../shared/i18n.ts')
setLang('zh')

const at = '2026-12-01T00:00:00.000Z'
const made = { createdAt: at, updatedAt: at }
const boss = {
  ...AgentInput.parse({ name: '统筹', cli: 'claude', canPlan: true, canDelegate: true }),
  id: 'm',
  ...made,
}
const warm = { ...boss, ...AgentInput.parse({ name: '会预热的', cli: 'commandcode' }), id: 'w' }
const reviewer = { ...AgentInput.parse({ name: '评审', cli: 'claude' }), id: 'r', origin: 'builtin:reviewer', ...made }

/** 停在「先问用户」的对话：计划第一步等的运行被用户结束了，后面还要推送；最近一轮失败着 */
const held = (id: string, more: Partial<Task> = {}): Task => {
  const input = { projectId: 'p1', mode: 'agent', agentId: 'm', prompt: '做登录页，做完推上去' }
  const tk = { ...newTask(input as never, undefined, at, id), id, title: id, status: 'failed', ...more } as Task
  applyPlan(tk, { steps: [{ title: '做登录页' }] }, at, 'push')
  bindWait(tk, tk.plans[0].steps[0].id, { kind: 'workflow', ref: `run-${id}`, label: '登录页' }, at)
  settleWait(tk, 'workflow', `run-${id}`, false, '2026-12-01T00:05:00.000Z', 'stopped')
  return tk
}
const seed = createTaskStore()
await seed.create(held('auto'))
await seed.create(held('review'))
await seed.create(held('asked'))
await seed.create(held('back'))
await seed.create(held('warm', { agentId: 'w', status: 'stopped', stopReason: 'user' }))
const gone = { path: path.join(dir, 'no-such-tree'), branch: 'agent/x', baseBranch: 'no-such-branch', state: 'active' }
await seed.create(held('lost', { worktree: gone as never }))
await seed.flushAll()

const app = tasksApi({
  agents: { list: async () => [boss, reviewer, warm], get: async (id: string) => (id === 'w' ? warm : boss) },
  workflows: { list: async () => [], get: async () => null },
  projectCategories: { list: async () => [], get: async () => null },
  projects: { list: async () => [], get: async (id: string) => ({ id, name: '项目', path: proj }) },
} as never)
const post = async (url: string, body: object) => {
  const r = await app.routes.request(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
  assert.equal(r.status, 200, await r.clone().text())
}
/** 这一轮收完以后的样子（CLI 起不来，很快就失败） */
const after = async (id: string) => {
  for (let i = 0; i < 200 && app.running(); i++) await new Promise((r) => setTimeout(r, 20))
  return (await app.get(id))!
}
const steps = (tk: Task) => tk.plans[0].steps.map((s) => s.status)

test('面板自己接着跑（到点自动继续、重启后自动继续）、失败后重试都不算用户发话，停点留着；自己暂停又点「继续执行」才解除', async () => {
  const tk = (await app.get('auto'))!
  releaseStop(tk, '2026-12-01T00:06:00.000Z')
  await post('/auto/resume', { auto: true })
  let now = await after('auto')
  assert.ok(askFirst(now))
  assert.deepEqual([steps(now), planStalled(now)], [['waiting', 'pending'], false])
  assert.equal(stopReleased(now), true)

  // 失败后点「重试」、换个模型重试：只是把失败的那一轮重发，用户可能还没看到「接下来怎么办」
  for (const body of [{ latest: false }, { model: 'claude-sonnet-5-5' }]) {
    await post('/auto/resume', body)
    now = await after('auto')
    assert.ok(askFirst(now), JSON.stringify(body))
    assert.deepEqual([steps(now), planStalled(now)], [['waiting', 'pending'], false])
  }
  assert.equal(stopReleased(now), false)

  // 自己暂停了、又自己点「继续执行」
  Object.assign(now, { status: 'stopped', stopReason: 'user' })
  await post('/auto/resume', { latest: false })
  now = await after('auto')
  assert.equal(askFirst(now), undefined)
  assert.deepEqual([steps(now), planStalled(now)], [['skipped', 'pending'], true])
})

test('停下以后只问了一句、那一轮失败了：点「重试」仍然只中性地问一次，不当成同意往下做', async () => {
  await post('/asked/messages', { text: '改了哪些文件？' })
  let now = await after('asked')
  assert.deepEqual([askFirst(now), !!justHeard(now)], [undefined, true])
  await post('/asked/resume', { latest: false })
  now = await after('asked')
  assert.ok(justHeard(now))
})

test('自己暂停以后进程又预热过一次：再点「继续执行」照样算他要接着做', async () => {
  await post('/warm/agent/activate', {})
  let now = await after('warm')
  assert.deepEqual([now.status, now.stopReason, !!askFirst(now)], ['stopped', 'user', true])
  await post('/warm/resume', { latest: false })
  now = await after('warm')
  assert.equal(askFirst(now), undefined, '以前预热把「自己暂停的」清掉了，停点解不开')
  // 预热排了几分钟以后回收进程的计时：不清掉的话测试进程一直不退出
  forgetPresence('warm')
})

test('先问了一句、又说「继续」，Agent 照着动了计划，再把「继续」撤回：不当成还同意，不点名催推送', async () => {
  await post('/back/messages', { text: '改了哪些文件？' })
  await after('back')
  await post('/back/messages', { text: '继续，推上去' })
  let now = await after('back')
  const { id, title } = now.plans[0].steps[1]
  applyPlan(now, { partial: true, steps: [{ id, title, status: 'running' }] }, new Date().toISOString(), 'push')
  assert.equal(justHeard(now), '')
  await post('/back/rewind', { messageId: now.messages.filter((m) => m.role === 'user').at(-1)!.id })
  now = await after('back')
  assert.deepEqual([!!justHeard(now), steps(now)], [true, ['skipped', 'pending']])
})

test('点「审查改动」只是要看一遍，没说接着做：停点留着', async () => {
  await post('/review/review', {})
  const now = await after('review')
  assert.equal(now.messages.filter((m) => m.role === 'user').length, 2, '审查的要求真的发出去了')
  assert.ok(askFirst(now))
  assert.equal(planStalled(now), false)
})

test('用户的话没到 Agent 手上：独立分支建不回来、排到下一轮，停点都留着', async () => {
  await post('/lost/messages', { text: '继续，推上去', messageId: '00000000-0000-4000-8000-000000000001' })
  const now = await after('lost')
  assert.equal(now.messages.find((m) => m.text === '继续，推上去')?.delivery?.how, 'lost')
  assert.ok(askFirst(now))

  // 正在执行、收不下插话的：排着，这一轮要是失败就丢了；真交出去的时候才算
  const tk = held('busy', { status: 'running', working: true })
  const run = createRun({
    live: new Map(),
    store: { update: async () => {} },
    notePlanInput: () => {},
    resetNudge: () => {},
  } as never)
  const msg = { id: 'u2', role: 'user', agentId: '', step: '', text: '继续', tools: [], at: new Date().toISOString() }
  const r = await run.deliver({ task: tk, rev: 0 } as never, msg as never, '继续', [])
  assert.equal(r.how, 'held')
  assert.ok(askFirst(tk))
  // 停到等下一句上了：排着的这条交给它，这时才算
  const got = waitChat(tk, new AbortController().signal, () => {})
  flushHeld(tk)
  assert.match((await got)!, /继续/)
  assert.equal(askFirst(tk), undefined)
})
