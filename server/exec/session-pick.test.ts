/**
 * 对话中途换模型、换接口时接哪个会话，对话里要不要说一声。运行：npx tsx --test server/exec/session-pick.test.ts
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { getCli } from '../../shared/clis.ts'
import { Task, TaskMessage, type ToolUse } from '../../shared/schema.ts'
import { newRunState, turnPlacer } from './run-state.ts'
import { pickSession } from './session-pick.ts'

const at = '2026-12-01T00:00:00.000Z'
const apis = [
  { id: 'api-1', name: '甲家' },
  { id: 'api-2', name: '乙家' },
]
type Run = NonNullable<TaskMessage['run']>

/** 之前的回复依次用了 runs，这一轮用 now：接哪个会话 */
function pick(
  runs: Partial<Run>[],
  now: { model: string; api?: string; prewarm?: boolean; compact?: boolean },
  cli = 'claude',
) {
  const messages = runs.flatMap((r, i) => [
    { id: `u${i}`, role: 'user', agentId: '', step: '', text: `第 ${i + 1} 句`, tools: [], at },
    { id: `a${i}`, role: 'agent', agentId: '', step: '', text: '好', tools: [], at, run: { cli, effort: '', ...r } },
  ])
  const task = Task.parse({
    id: 't1',
    projectId: 'p1',
    title: '示例',
    mode: 'chat',
    agentId: 'a1',
    status: 'running',
    sessions: { a1: 's1' },
    sessionCli: 'claude',
    messages: [...messages, { id: 'ask', role: 'user', agentId: '', step: '', text: '这一句', tools: [], at }],
    createdAt: at,
    updatedAt: at,
  })
  const go = () =>
    pickSession({
      def: getCli(cli)!,
      cliId: cli,
      model: now.model,
      effort: '',
      cwd: '/p',
      cs: now.api ? { api: { id: now.api } } : {},
      task,
      apis,
      sessionKey: 'a1',
      chat: true,
      compact: !!now.compact,
      prewarm: !!now.prewarm,
      retryCarry: '',
    })
  return { task, go, ...go() }
}

test('同一个接口里换模型：接着原来的会话，不带文字、不提示，记下会话里有别的模型的历史', () => {
  const same = pick([{ model: 'a', api: 'api-1' }], { model: 'b', api: 'api-1' })
  assert.deepEqual([same.resume, same.carry, same.note, same.mixed()], ['s1', '', '', true])
  const kept = pick([{ model: 'a', api: 'api-1' }], { model: 'a', api: 'api-1' })
  assert.deepEqual([kept.resume, kept.mixed()], ['s1', false])
  // 换完第一句碰上限流留下一条新模型的失败记录：下一句被拒时仍然认得出会话里有旧模型的历史
  const later = pick(
    [
      { model: 'a', api: 'api-1' },
      { model: 'b', api: 'api-1' },
    ],
    { model: 'b', api: 'api-1' },
  )
  assert.deepEqual([later.resume, later.mixed()], ['s1', true])
})

test('新模型接着旧会话调过工具：接口认这份历史，之后再报请求无效不是历史的问题，不能丢会话重来', () => {
  const x = pick([{ model: 'a', api: 'api-1' }], { model: 'b', api: 'api-1' })
  const reply = (tools: Partial<ToolUse>[]) =>
    x.task.messages.push(
      TaskMessage.parse({
        id: 'r',
        role: 'agent',
        agentId: '',
        run: { cli: 'claude', model: 'b', api: 'api-1' },
        at,
        tools,
      }),
    )
  // 面板写的状态行、CLI 自己压缩都不说明新模型读过历史
  reply([
    { kind: 'other', name: '提示', label: '模型请求失败，2 秒后第 1 次重试', detail: '' },
    { kind: 'compact', label: '压缩上下文', detail: '', ms: 900 },
  ])
  assert.equal(x.mixed(), true)
  reply([{ kind: 'run', label: 'npm test', detail: '', ms: 1200 }])
  assert.equal(x.mixed(), false, '同一轮里做到一半才报错，也按这一刻的消息算')
  x.task.messages.push(
    TaskMessage.parse({ id: 'r2', role: 'agent', agentId: '', run: { cli: 'claude', model: 'a', api: 'api-1' }, at }),
  )
  assert.equal(x.mixed(), true, '又换去别的模型回复过：重新算')
})

test('换模型时接口也换了：开新会话带文字，对话里写从哪家换到哪家，不重复说', () => {
  const cross = pick([{ model: 'a', api: 'api-1' }], { model: 'b', api: 'api-2' })
  assert.equal(cross.resume, undefined)
  assert.match(cross.carry, /第 1 句/)
  assert.match(cross.note, /甲家 → 乙家/)
  assert.match(pick([{ model: 'a', api: '' }], { model: 'b', api: 'api-1' }).note, /账号登录 → 甲家/)
  assert.match(pick([{ model: 'a' }], { model: 'b', api: 'api-1' }).note, /旧版面板记的/)
  // 先预热过一次、说过了：真正发消息那一轮不再说第二遍
  cross.task.messages.push({ id: 'n', role: 'system', agentId: '', step: '', text: cross.note, tools: [], at })
  assert.equal(cross.go().note, '')
})

test('节点、子任务换了一家供应商接着跑：旧会话丢掉重开，在它下面写一行；还是原来那家的照旧续接', () => {
  const step = (api: string) => {
    const { task } = pick([], { model: 'a' })
    task.steps = [{ id: 'a1', usage: { cli: 'claude', api: 'api-1' } }] as Task['steps']
    const def = getCli('claude')!
    const same = { def, cliId: 'claude', model: 'a', effort: '', cwd: '/p', task, apis, sessionKey: 'a1' }
    return pickSession({
      ...same,
      cs: { api: { id: api } },
      chat: false,
      compact: false,
      prewarm: false,
      retryCarry: '',
    })
  }
  const kept = step('api-1')
  assert.deepEqual([kept.resume, kept.stale, kept.note], ['s1', false, ''])
  const moved = step('api-2')
  assert.deepEqual([moved.resume, moved.stale], [undefined, true])
  assert.match(moved.note, /乙家/)
})

test('只换接口、模型没变：照旧续接', () => {
  const r = pick([{ model: 'a', api: 'api-1' }], { model: 'a', api: 'api-2' })
  assert.deepEqual([r.resume, r.note, r.mixed()], ['s1', '', true])
})

test('「审查改动」也是用户的一句话，要记下它那一轮的位置：不记的话撤回到它会当成旧数据，前面的只能按文字带', () => {
  const x = pick([{ model: 'a' }], { model: 'a' })
  assert.equal(x.asker?.id, 'ask')
  assert.equal(pick([{ model: 'a' }], { model: 'a', compact: true }).asker, undefined, '压缩没有触发它的用户消息')
  const op = { kind: 'review', target: { type: 'uncommitted' } } as const
  const mark = (cli: string) => {
    const st = newRunState(false, '')
    st.turnMark = { ...st.turnMark, id: 'r1', end: 'e1' }
    turnPlacer({ task: x.task, sessionKey: 'a1', st, asker: x.asker, op, def: getCli(cli)! })()
    return x.asker?.turn
  }
  assert.deepEqual(mark('codex'), { session: 's1', id: '', end: '' }, 'Codex 自带审查的那一轮能不能截没核实过')
  assert.equal(mark('claude')?.end, 'e1')
})
