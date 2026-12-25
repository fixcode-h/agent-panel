/**
 * 对话停下以后，子任务的进程常晚几十毫秒才退出：不能再把结果交回、不能又标成执行中
 * （用户 2026-12-25 报「点了停止还这样」：按钮变不回来，对话末尾还冒出一行「子任务交回了结果」）。
 * 运行：npm run test:unit
 */
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'

// 任务记录放在临时数据目录，别碰本机的
process.env.AGENT_PANEL_DATA = mkdtempSync(path.join(tmpdir(), 'agent-panel-stop-late-'))

const { setLang } = await import('../../shared/i18n.ts')
const { AgentInput } = await import('../../shared/schema.ts')
const { newTask } = await import('../../shared/task.ts')
const { blankStep } = await import('../../shared/flow/index.ts')
const { helperGate, runEngineTurn } = await import('../../shared/engine/index.ts')
const { resumeNote } = await import('../../shared/resume-kids.ts')
const { createTaskStore } = await import('./store.ts')
const { settleLeftover } = await import('./routes/actions/stop.ts')
type Task = import('../../shared/schema.ts').Task
type AgentResult = import('../../shared/engine/host.ts').AgentResult

setLang('zh')

const agents = [{ ...AgentInput.parse({ name: '开发' }), id: 'w', createdAt: '', updatedAt: '' }]
const later = (ms: number) => new Promise((r) => setTimeout(r, ms))

/** 对话派了两个子任务，停在那里等它们；end 决定对话这边怎么收：被停止，或者 CLI 自己失败 */
async function waitingChat(end: 'stop' | 'fail') {
  const task = {
    ...newTask({ projectId: 'p', mode: 'chat', prompt: '查一下', agentId: 'w' } as never, undefined, '', 'chat'),
    id: 'chat',
  } as Task
  const ac = new AbortController()
  let n = 0
  let exited: () => void = () => {}
  const lateExit = new Promise<void>((r) => (exited = r))
  await runEngineTurn({
    task,
    agents,
    workflows: [],
    prompt: '查一下',
    signal: ac.signal,
    stopReason: () => (end === 'stop' ? 'user' : undefined),
    changed: () => {},
    newId: () => `id${++n}`,
    runAgent: async (call): Promise<AgentResult> => {
      if (call.step?.slot === 'sub') {
        if (call.step.title === '先做完的') {
          call.orch?.submitResult?.({ state: 'done', summary: '查到了', left: '' })
          return { ok: true, text: '查到了' }
        }
        // 另一个还在跑：对话这边先停下，它的进程过一会儿才退
        await new Promise((r) => ac.signal.addEventListener('abort', r, { once: true }))
        await later(40)
        setTimeout(exited, 20)
        return { ok: false, stopped: true, error: '' }
      }
      const orch = call.orch!
      const got = orch.spawn([
        { title: '先做完的', instructions: '查 a' },
        { title: '还在跑的', instructions: '查 b' },
      ])
      assert.equal(got.ids.length, 2, got.error)
      // runner 停在「等子任务」上就是挂着这一批（server/exec/run-wait.ts 的 gate）
      void orch.helperBatch()
      await later(10)
      ac.abort()
      return end === 'stop' ? { ok: false, stopped: true, error: '' } : { ok: false, error: 'CLI 出错了' }
    },
  })
  const status = task.status
  await lateExit
  return { task, status }
}

test('停止后才退出的子任务：不交回结果、不再标成执行中，没做完的留着接着做', async () => {
  const { task, status } = await waitingChat('stop')
  assert.equal(status, 'stopped')
  assert.equal(task.status, 'stopped')
  assert.ok(!task.working, '停下以后不能又变回执行中')
  assert.ok(!task.messages.some((m) => m.panel === 'helpers'), '不冒出「子任务交回了结果」')
  const [done, cut] = task.steps.filter((s) => s.slot === 'sub')
  assert.equal(done.status, 'done')
  assert.deepEqual([cut.status, cut.interrupted], ['pending', true])
  // 做完的那个没交回过：继续执行时告诉对话去哪取，不然它以为还没查、又派一遍
  const note = resumeNote(task)
  assert.match(note, /已经做完的子任务：「先做完的」（id @chat\/sub\/h1）[\s\S]*wait_results/)
  assert.doesNotMatch(note, /已经做完的子任务：[^\n]*还在跑的/)
})

test('对话的 CLI 自己失败了，子任务随后才退出：同样不再标成执行中', async () => {
  const { task, status } = await waitingChat('fail')
  assert.equal(status, 'failed')
  assert.equal(task.status, 'failed')
  assert.ok(!task.working)
  assert.ok(!task.messages.some((m) => m.panel === 'helpers'))
})

test('等子任务的闸口：停止信号在开始等之前就断了，马上返回，不等子任务结束', async () => {
  const ac = new AbortController()
  ac.abort()
  const gate = helperGate(() => new Promise(() => {}))
  const r = await Promise.race([gate.wait(ac.signal), later(200).then(() => 'timeout')])
  assert.equal(r, '')
})

test('交回过的子任务不在续接说明里再提一遍', () => {
  const at = '2026-12-25T02:00:00.000Z'
  const sub = (id: string, title: string) => ({
    ...blankStep({ id, parentId: '@chat', slot: 'sub', kind: 'agent', title, agentId: '' }),
    status: 'done' as const,
    endedAt: '2026-12-25T02:05:00.000Z',
  })
  const base = newTask({ projectId: 'p', mode: 'chat', prompt: 'x' } as never, undefined, '', 't')
  const task = {
    ...base,
    turns: [{ startedAt: at, status: 'stopped' }],
    steps: [
      sub('@chat/sub/h1', '交回过的'),
      { ...sub('@chat/sub/h2', '上一轮的'), endedAt: '2026-12-25T01:00:00.000Z' },
    ],
    messages: [{ id: 'm', role: 'system', panel: 'helpers', results: ['@chat/sub/h1'], text: '', tools: [], at }],
  } as unknown as Task
  assert.doesNotMatch(resumeNote(task), /已经做完的子任务/)
})

test('记录还写着执行中、面板里却没有在跑的：点停止当场收口，在跑的不动', async () => {
  const store = createTaskStore()
  await store.create({
    ...newTask({ projectId: '', mode: 'chat', prompt: '查一下' } as never, undefined, '', 'left'),
    id: 'left',
    status: 'running',
    working: true,
  })
  const scope = (live: string[]) => ({ store, live: new Map(live.map((x) => [x, {}])), startQueue: new Map() }) as never
  await settleLeftover(scope(['left']), 'left')
  assert.equal((await store.get('left'))!.working, true, '在执行位里的由它自己收')
  await settleLeftover(scope([]), 'left')
  const back = (await store.get('left'))!
  assert.equal(back.status, 'stopped')
  assert.ok(!back.working)
  assert.equal(back.stopReason, 'user', '按用户停的记，不说「面板核对时发现」')
  assert.ok(!back.messages.some((m) => m.role === 'system'))
})
