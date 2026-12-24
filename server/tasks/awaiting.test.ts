/**
 * 五处「该不该接着推」用的是同一份「在等什么」（shared/tasks/awaiting.ts）：结束前钩子和一轮结束后的提醒对同一个局面
 * 必须给同一个答案。每个局面先问钩子，再走一轮结束后那条路，看有没有真的推出去。运行：npm run test:unit
 */
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'

process.env.AGENT_PANEL_DATA = mkdtempSync(path.join(tmpdir(), 'agent-panel-awaiting-'))
const { createDrive } = await import('./drive.ts')
const { settleChildTurn } = await import('./children/turn-end.ts')
const { clearAsked } = await import('./turn-judge.ts')

type Any = Record<string, any>
const at = '2026-12-01T00:00:00.000Z'
const step = (id: string, status: string, wrapUp = '') => ({
  id,
  title: id,
  status,
  note: '',
  waits: [],
  children: [],
  ...(wrapUp && { wrapUp }),
})
const plan = (...steps: Any[]) => [{ id: 'p', title: '', createdAt: at, doneAt: '', steps }]
/** 计划做到一半 */
const half = () => plan(step('a', 'done'), step('b', 'pending'))
/** 别的都做完了，只差请父对话收尾 */
const wrapLeft = () => plan(step('a', 'done'), step('请验收', 'pending', 'merge'))
let n = 0
const conv = (over: Any = {}): Any => ({
  id: `c${++n}`,
  projectId: 'p',
  parentTaskId: '',
  agentId: 'a',
  mode: 'task',
  resolved: false,
  title: 'x',
  requests: [],
  steps: [],
  changes: [],
  inbox: [],
  turns: [],
  runs: [],
  working: true,
  status: 'running',
  awaitingUser: false,
  updatedAt: at,
  createdAt: at,
  turnDoneAt: at,
  messages: [
    { id: 'u1', role: 'user', tools: [], text: '做这件事', at },
    { id: 'a1', role: 'agent', tools: Array(4).fill({ kind: 'run', name: 'Bash', label: 'ls' }), text: '', at },
  ],
  plans: half(),
  ...over,
})

/**
 * 同一个局面问两层：hook 是结束前钩子的答案，sent 是一轮结束后真推出去的条数。
 * 两层各在自己的「没问过」上判：钩子拦过的记号先清掉，看的是条件对不对得上，不是谁先问
 */
async function both(tk: Any, x: { jobs?: Any[]; kids?: Any[] } = {}) {
  const sent: string[] = []
  const all = [tk, ...(x.kids ?? [])]
  const sc: any = {
    live: new Map([[tk.id, { task: tk, rev: 0, done: Promise.resolve() }]]),
    startQueue: new Map(),
    merging: new Set(),
    mergeNudged: new Set(),
    planNudged: new Map(),
    PLAN_NUDGE_MS: 5,
    background: { list: (id: string) => (id === tk.id ? (x.jobs ?? []) : []) },
    pendingJobs: () => 0,
    store: {
      get: async (id: string) => all.find((t) => t.id === id) ?? null,
      list: async () => all,
      update: async () => {},
    },
    deps: { projects: { get: async () => null }, agents: { list: async () => [] } },
    alertOn: () => () => {},
    wakeConv: async (_id: string, text: string) => void sent.push(text),
    sendToChild: async (_p: string, _id: string, text: string) => (sent.push(text), { ok: true }),
  }
  const kidsBusy = async () => ({ working: (x.kids ?? []).filter((k) => k.working).length, runs: 0 })
  const drive = createDrive(sc, { reportChild: async () => {}, kidsBusy })
  const hook = await drive.beforeEnd(tk.id, {})
  clearAsked(tk.id)
  sc.mergeNudged.clear()
  tk.working = false
  tk.awaitingUser = true
  const turn = { since: at, tools: 4, acts: 4 } as any
  // 上报父对话不是这里要看的（它要一整套 scope）：起不来只会记日志
  if (tk.parentTaskId)
    settleChildTurn(
      {
        sc,
        drive,
        counts: { scan: null },
        mergeStalls: new Map(),
        reportedState: new Map(),
        completing: new Map(),
      } as any,
      tk as never,
      turn,
    )
  else if (!(await drive.nudgeWrapUp(tk as never))) await drive.nudgePlan(tk as never, turn)
  await new Promise((r) => setTimeout(r, 40))
  return { block: hook.block, why: hook.why, sent: sent.length }
}

const service = [{ id: 'j', state: 'running', service: true }]
const job = [{ id: 'j', state: 'running' }]
const watch = {
  waits: [
    {
      id: 'w',
      by: 'x',
      targets: [{ id: 'k', title: '另一个' }],
      until: 'done',
      then: 'wake',
      state: 'waiting',
      createdAt: at,
    },
  ],
}
const kid = (over: Any = {}) => conv({ parentTaskId: 'top', working: true, plans: [], ...over })
/** 用户结束了一次工作流运行：那一步停在「先问用户」，后面还有推送 */
const askUser = () =>
  plan(
    {
      ...step('做登录页', 'waiting'),
      waits: [
        { kind: 'workflow', ref: 'r', label: '登录页', state: 'failed', stopped: true, at },
        { kind: 'user', ref: 'ask-first', label: '用户决定接下来怎么办', state: 'waiting', at },
      ],
    },
    step('推送', 'pending', 'push'),
  )
const askedWrap = () => kid({ working: false, awaitingUser: true, child: { wrapRequest: { state: 'requested', at } } })

/** 局面 → 两层都推，还是都不推 */
const CASES: [string, () => [Any, { jobs?: Any[]; kids?: Any[] }?], boolean][] = [
  ['计划没做完，没在等', () => [conv()], true],
  ['计划没做完，在等一条后台命令', () => [conv(), { jobs: job }], false],
  // V1-2 (a)：以前钩子放行、轮后照推
  ['计划没做完，只挂着常驻服务', () => [conv(), { jobs: service }], true],
  // V1-2 (b)：以前两层都拦，而登记工具说的是「结束这一轮」
  ['子对话计划没做完，登记了等别的对话、没绑步骤', () => [conv({ parentTaskId: 'top', watch })], false],
  ['子对话没列计划，登记了等别的对话', () => [conv({ parentTaskId: 'top', watch, plans: [] })], false],
  // 以前钩子放行、轮后照推
  [
    '计划没做完，子任务在跑、没绑步骤',
    () => [conv({ steps: [{ id: 'h', slot: 'sub', status: 'running', title: 'h' }] })],
    false,
  ],
  ['计划没做完，名下子对话在跑、没绑步骤', () => [conv({ id: 'top' }), { kids: [kid()] }], false],
  ['没列计划、动过手，没在等', () => [conv({ plans: [] })], true],
  ['没列计划、动过手，只挂着常驻服务', () => [conv({ plans: [] }), { jobs: service }], true],
  ['用户结束了一次运行、后面还有推送：先问用户', () => [conv({ plans: askUser() })], false],
  // Agent 另开了一份计划去推送：停点还在前一份上
  ['用户结束了一次运行、又另开了一份计划', () => [conv({ plans: [...askUser(), ...half()] })], false],
  ['有子对话请了收尾', () => [conv({ id: 'top' }), { kids: [askedWrap()] }], true],
  ['有子对话请了收尾，另一个还在跑', () => [conv({ id: 'top' }), { kids: [askedWrap(), kid()] }], true],
  ['有子对话请了收尾，父对话自己在等编译', () => [conv({ id: 'top' }), { kids: [askedWrap()], jobs: job }], false],
  ['子对话只差请收尾', () => [conv({ parentTaskId: 'top', plans: wrapLeft() })], true],
  // 复查另查出的一处：以前两层都不提醒，没人催它 submit_merge
  [
    '子对话只差请收尾，开着开发服务器',
    () => [conv({ parentTaskId: 'top', plans: wrapLeft() }), { jobs: service }],
    true,
  ],
  [
    '子对话只差请收尾，在等一条后台命令',
    () => [conv({ parentTaskId: 'top', plans: wrapLeft() }), { jobs: job }],
    false,
  ],
]
for (const [name, make, push] of CASES)
  test(`${name}：两层都${push ? '推' : '不推'}`, async () => {
    const [tk, x] = make()
    const r = await both(tk, x)
    assert.equal(r.block, push, `结束前钩子 why=${r.why}`)
    assert.equal(r.sent, push ? 1 : 0, '一轮结束后的提醒')
  })
