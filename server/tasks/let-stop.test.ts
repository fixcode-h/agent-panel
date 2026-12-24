/**
 * 停就是停（2026-12-23 复查 V1-1）：用户放行了「没做完不收尾」、或在设置里关掉它以后，一轮结束后的四条提醒
 * 都不再推，只在对话里留一行说明；用户再发话就恢复。结束前钩子同一轮里已经问过的也不再另开一轮推。
 * 运行：npm run test:unit
 */
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { addGrant, endStopRelease, releaseStop, stopReleased } from '../../shared/grants/store.ts'

process.env.AGENT_PANEL_DATA = mkdtempSync(path.join(tmpdir(), 'agent-panel-let-stop-'))
const { createDrive } = await import('./drive.ts')
const { settleChildTurn } = await import('./children/turn-end.ts')
const { setBuiltin, setProjectBuiltin } = await import('../hooks/store.ts')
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
let n = 0
const conv = (over: Any = {}): Any => ({
  id: `s${++n}`,
  projectId: 'p1',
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
  grants: { rules: [] },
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
  plans: plan(step('a', 'done'), step('b', 'pending')),
  ...over,
})

function setup(tk: Any, kids: Any[] = []) {
  const sent: string[] = []
  const letters: { text: string; wake: boolean }[] = []
  const parent = conv({ id: 'top' })
  const all = [tk, parent, ...kids]
  const get = async (id: string) => all.find((t) => t.id === id) ?? null
  const planNudged = new Map<string, string>()
  const sc: any = {
    live: new Map([[tk.id, { task: tk, rev: 0, done: Promise.resolve() }]]),
    startQueue: new Map(),
    merging: new Set(),
    mergeNudged: new Set(),
    planNudged,
    PLAN_NUDGE_MS: 5,
    background: { list: () => [] },
    pendingJobs: () => 0,
    store: { get, list: async () => all, update: async () => {} },
    deps: { projects: { get: async () => null }, agents: { list: async () => [] } },
    alertOn: () => () => {},
    childRecovering: () => false,
    releaseAfter: async () => {},
    childUnmerged: async () => false,
    stuckAfterNudge: (t: Any) => planNudged.has(t.id),
    peerOf: async () => undefined,
    noteParent: async (...a: any[]) => void letters.push({ text: a[2], wake: a[8] }),
    wakeConv: async (_id: string, text: string) => void sent.push(text),
    sendToChild: async (_p: string, _id: string, text: string) => (sent.push(text), { ok: true }),
  }
  const reported: string[] = []
  const drive = createDrive(sc, {
    reportChild: async (id) => void reported.push(id),
    kidsBusy: async () => ({ working: 0, runs: 0 }),
  })
  const ctx: any = {
    sc,
    drive,
    counts: { scan: null },
    mergeStalls: new Map(),
    reportedState: new Map(),
    completing: new Map(),
  }
  const turn = { since: at, tools: 4, acts: 4 } as any
  /** 走一遍一轮结束后那条路，等提醒真发出去的那一下 */
  const end = async () => {
    tk.working = false
    tk.awaitingUser = true
    if (tk.parentTaskId) settleChildTurn(ctx, tk as never, turn)
    else if (!(await drive.nudgeWrapUp(tk as never))) await drive.nudgePlan(tk as never, turn)
    await new Promise((r) => setTimeout(r, 40))
  }
  return { sc, drive, sent, letters, end }
}
const lines = (tk: Any) => tk.messages.filter((m: Any) => m.role === 'system' && !m.panel)
const say = (tk: Any, over: Any = {}) =>
  tk.messages.push({
    id: `u${++n}`,
    role: 'user',
    tools: [],
    text: '接着做',
    at: new Date(Date.now() + 5).toISOString(),
    ...over,
  })

test('放行「这一次」：管到用户自己下一次发话；父对话来的信、面板推的结果不算发话；点继续执行就作废', () => {
  const tk = conv()
  const now = '2026-12-02T00:00:00.000Z'
  releaseStop(tk as never, now)
  assert.equal(stopReleased(tk as never), true)
  const later = '2026-12-02T00:01:00.000Z'
  const letter = { rel: 'parent', kind: 'task', id: 'top', title: '' }
  tk.messages.push({ id: 'x1', role: 'user', peer: letter, tools: [], text: '再改一处', at: later })
  tk.messages.push({ id: 'x2', role: 'system', panel: 'background', tools: [], text: '命令跑完了', at: later })
  assert.equal(stopReleased(tk as never), true, '父对话的 AI、后台结果不是用户发话')
  // 父对话转述时附了用户原话（send_to_conversation 的 quote）：用户在父对话里叫它接着做，就是发过话了；附的是放行之前说的不算
  const quoted = (when: string) => [
    ...tk.messages,
    {
      id: 'q',
      role: 'user',
      tools: [],
      text: '接着做',
      at: later,
      peer: { ...letter, said: [{ id: 'w', at: when, text: '接着做' }] },
    },
  ]
  assert.equal(stopReleased({ ...tk, messages: quoted('2026-12-01T12:00:00.000Z') } as never), true)
  assert.equal(stopReleased({ ...tk, messages: quoted(later) } as never), false)
  // 授权卡上记别的规则不能把放行冲掉
  addGrant(tk as never, 'cmd:git status')
  assert.equal(stopReleased(tk as never), true)
  tk.messages.push({ id: 'x3', role: 'user', tools: [], text: '接着做', at: later })
  assert.equal(stopReleased(tk as never), false)
  const other = conv()
  releaseStop(other as never, now)
  endStopRelease(other as never)
  assert.equal(stopReleased(other as never), false)
  assert.deepEqual(other.grants, { rules: [] })
})

for (const how of ['这一次', '本对话不再询问'] as const)
  test(`放行（${how}）以后：计划没做完停下来，一轮结束后不再推，对话里只留一行`, async () => {
    const tk = conv()
    const x = setup(tk)
    if (how === '这一次') releaseStop(tk as never)
    else addGrant(tk as never, 'gate:keep-going')
    await x.end()
    assert.deepEqual(x.sent, [])
    assert.equal(lines(tk).length, 1)
    assert.match(lines(tk)[0].text, /按你的放行停在这里/)
    assert.equal(lines(tk)[0].alert, undefined, '停下是用户要的，不是警告')
    // 后台结果又开了一轮、又停在这里：不再刷一行
    tk.messages.push({
      id: 'b1',
      role: 'system',
      panel: 'background',
      tools: [],
      text: '命令跑完了',
      at: new Date().toISOString(),
    })
    await x.end()
    assert.deepEqual(x.sent, [])
    assert.equal(lines(tk).length, 1)
    // 用户再发话：「这一次」到头了，照常推；「不再询问」的一直不推
    await new Promise((r) => setTimeout(r, 10))
    say(tk)
    await x.end()
    assert.equal(x.sent.length, how === '这一次' ? 1 : 0)
  })

test('在设置里关掉（全局或只关这个项目）：不推，对话里说明是开关关着；别的项目照推', async () => {
  await setBuiltin('keep-going', false)
  const a = conv()
  const x = setup(a)
  await x.end()
  assert.deepEqual(x.sent, [])
  assert.match(lines(a)[0].text, /「没做完不收尾」关着/)
  await setBuiltin('keep-going', true)
  await setProjectBuiltin('p1', 'keep-going', false)
  const y = setup(conv())
  await y.end()
  assert.deepEqual(y.sent, [])
  const z = setup(conv({ projectId: 'p2' }))
  await z.end()
  assert.equal(z.sent.length, 1)
  await setProjectBuiltin('p1', 'keep-going', null)
})

test('没列计划的收尾自检：等的那一会儿里用户又说了一句、跑完了新的一轮，就不为上一轮再问', async () => {
  const quiet = conv({ plans: [] })
  const a = setup(quiet)
  await a.end()
  assert.equal(a.sent.length, 1, '前提：没人打断时会问一次')

  // 对话在内存里只有一份：要拿记下来的完成时间比，拿两个对象比永远一样
  const busy = conv({ plans: [] })
  const b = setup(busy)
  const done = b.end()
  await new Promise((r) => setTimeout(r, 1))
  busy.turnDoneAt = new Date(Date.now() + 1000).toISOString()
  await done
  assert.deepEqual(b.sent, [])
})

test('放行以后另外三条提醒也不推：没列计划的收尾自检、催父对话收尾、催子对话请收尾', async () => {
  // 收尾自检：没有计划说不出还差什么，不留行
  const a = conv({ plans: [] })
  releaseStop(a as never)
  const xa = setup(a)
  await xa.end()
  assert.deepEqual(xa.sent, [])
  assert.equal(lines(a).length, 0)
  // 父对话名下有子对话在等收尾
  const b = conv()
  releaseStop(b as never)
  const xb = setup(b, [
    conv({ parentTaskId: b.id, working: false, plans: [], child: { wrapRequest: { state: 'requested', at } } }),
  ])
  await xb.end()
  assert.deepEqual(xb.sent, [])
  assert.equal(lines(b).length, 1)
  // 子对话只差请收尾：不催它，照常让父对话知道，但不叫醒父对话、写明是用户放行的
  const c = conv({ parentTaskId: 'top', plans: plan(step('a', 'done'), step('请验收', 'pending', 'merge')) })
  releaseStop(c as never)
  const xc = setup(c)
  await xc.end()
  assert.deepEqual(xc.sent, [])
  assert.equal(xc.sc.mergeNudged.has(c.id), false, '没提醒就不记提醒过，用户发话以后还能提醒')
  assert.equal(xc.letters.length, 1)
  assert.equal(xc.letters[0].wake, false)
  assert.match(xc.letters[0].text, /用户知道它没做完，在它的对话里点了放行/)
  // 后台结果又开了几轮、每轮都停在这里：同一个结论只报一次，也不占「催合回」的次数
  for (const i of [1, 2, 3, 4]) {
    c.turnDoneAt = `2026-12-01T00:0${i}:00.000Z`
    await xc.end()
  }
  assert.equal(xc.letters.length, 1)
  xc.sc.mergeNudged.add(c.id)
  await new Promise((r) => setTimeout(r, 5))
  say(c)
  await new Promise((r) => setTimeout(r, 10))
  await xc.end()
  assert.match(
    xc.letters[1].text,
    /这是它第 2 次停在这里没请收尾/,
    '用户发话以后它真的不请收尾：照常从头数、告诉父对话',
  )
  assert.equal(xc.letters[1].wake, true)
})

test('子对话做到一半被放行停下：父对话收到说明但不被叫醒；关掉开关的照常叫醒父对话，信里不说「提醒过它」', async () => {
  const a = conv({ parentTaskId: 'top' })
  releaseStop(a as never)
  const xa = setup(a)
  await xa.end()
  assert.deepEqual(xa.sent, [])
  assert.deepEqual(
    xa.letters.map((l) => l.wake),
    [false],
  )
  assert.match(xa.letters[0].text, /不要自动交回/)
  await setBuiltin('keep-going', false)
  const xb = setup(conv({ parentTaskId: 'top' }))
  await xb.end()
  await setBuiltin('keep-going', true)
  assert.deepEqual(xb.sent, [])
  assert.deepEqual(
    xb.letters.map((l) => l.wake),
    [true],
  )
  assert.match(xb.letters[0].text, /用户在设置里关掉了「没做完不收尾」，面板没有催它/)
  assert.doesNotMatch(xb.letters[0].text, /提醒过它/)
})

for (const how of ['这一次', '本对话不再询问'] as const)
  test(`放行（${how}）停下以后又开了一轮，它自己说了卡住：照常当卡住告诉父对话并叫醒，不说成用户放行的`, async () => {
    const tk = conv({ parentTaskId: 'top' })
    const x = setup(tk)
    if (how === '这一次') releaseStop(tk as never)
    else addGrant(tk as never, 'gate:keep-going')
    // 放行的那一轮里交代卡住：用户看着它停的，仍按放行说
    tk.turnEnds = [{ outcome: 'blocked', need: '先停在这里', at: new Date().toISOString() }]
    await x.end()
    assert.deepEqual(
      x.letters.map((l) => l.wake),
      [false],
    )
    // 之后父对话又交代了一件事，进度没变，它缺东西做不下去
    const next = (ms: number) => new Date(Date.now() + ms).toISOString()
    const peer = { rel: 'parent', kind: 'task', id: 'top', title: '' }
    tk.messages.push({ id: 'p1', role: 'user', peer, tools: [], text: '换个写法再试', at: next(5) })
    tk.turnEnds.push({ outcome: 'blocked', need: '缺测试账号', at: next(10) })
    await x.end()
    assert.deepEqual(x.sent, [], '放行还管用：不推它')
    assert.deepEqual(
      x.letters.map((l) => l.wake),
      [false, true],
    )
    assert.match(x.letters[1].text, /它说了卡住/)
    assert.doesNotMatch(x.letters[1].text, /点了放行/)
  })

test('结束前钩子这一轮已经为同一个进度拦过、它还是停了：不另开一轮推，留警告；进度变了、来了新输入照推', async () => {
  const tk = conv({ parentTaskId: 'top' })
  const x = setup(tk)
  assert.equal((await x.drive.beforeEnd(tk.id, {})).why, 'plan-open')
  await x.end()
  assert.deepEqual(x.sent, [])
  assert.equal(lines(tk).length, 1)
  assert.equal(lines(tk)[0].alert?.level, 'warn')
  assert.equal(x.letters.length, 1, '父对话要知道它停在这里')
  // 拦过以后又做完一步才停：不是同一个进度，钩子没为它问过
  const b = conv()
  const y = setup(b)
  await y.drive.beforeEnd(b.id, {})
  b.plans[0].steps.push(step('c', 'pending'))
  b.plans[0].steps[1].status = 'done'
  await y.end()
  assert.equal(y.sent.length, 1)
  // 拦过以后用户又发了话（新的一轮，钩子没问到）
  const c = conv()
  const z = setup(c)
  await z.drive.beforeEnd(c.id, {})
  await new Promise((r) => setTimeout(r, 5))
  say(c)
  await z.end()
  assert.equal(z.sent.length, 1)
  // 钩子没装上的 CLI 没有这条记录：照旧由一轮结束后的提醒兜底
  const d = conv()
  const w = setup(d)
  clearAsked(d.id)
  await w.end()
  assert.equal(w.sent.length, 1)
})

test('放行了也照样留空转和卡住的警告（那是告诉用户停在哪，不是推它）', async () => {
  const tk = conv({ turnEnds: [{ outcome: 'blocked', need: '缺测试账号', at: '2026-12-01T00:00:01.000Z' }] })
  releaseStop(tk as never)
  const x = setup(tk)
  await x.end()
  assert.deepEqual(x.sent, [])
  assert.match(lines(tk)[0].text, /卡住了：缺测试账号/)
})

test('子对话做完时父对话停在一半：叫起来接着做；还有别的在跑、用户放行了、它自己交代过结束的只放收件箱', async () => {
  const done = () => conv({ parentTaskId: 'top', plans: plan(step('a', 'done')) })
  const wakes = async (over: Any, kids: Any[] = []) => {
    const x = setup(done(), kids)
    Object.assign(await x.sc.store.get('top'), { working: false, awaitingUser: true, ...over })
    await x.end()
    assert.match(x.letters[0].text, /已完成/)
    return x.letters.map((l) => l.wake)
  }
  assert.deepEqual(await wakes({}), [true], '它在跑的时候面板没催父对话，做完了没人叫就停在一半')
  assert.deepEqual(await wakes({}, [conv({ parentTaskId: 'top' })]), [false], '等最后一个做完再叫')
  const free = conv({ id: 'top' })
  releaseStop(free as never)
  assert.deepEqual(await wakes({ grants: free.grants }), [false])
  const end = [{ outcome: 'blocked', need: '缺测试账号', at: '2026-12-01T00:00:01.000Z' }]
  assert.deepEqual(await wakes({ turnEnds: end }), [false], '它说了在等用户')
  assert.deepEqual(await wakes({ plans: plan(step('a', 'done')) }), [false], '计划做完了的不打扰')
  assert.deepEqual(await wakes({ working: true }), [false], '正在执行的实时交给它，不另开一轮')
})

test('用户在「先问用户」的停点上只回了一句：钩子和一轮结束后的提醒合起来只问一次、不点名推送，问过还停着就当在等他，不留警告', async () => {
  const heard = () =>
    conv({ plans: [{ ...plan(step('做登录页', 'skipped'), step('推送', 'pending', 'push'))[0], heardAt: at }] })
  // 没有钩子的 CLI：轮后问一次
  const a = heard()
  const xa = setup(a)
  await xa.end()
  assert.equal(xa.sent.length, 1)
  assert.match(xa.sent[0], /按他说的做/)
  assert.doesNotMatch(xa.sent[0], /「推送」/)
  await xa.end()
  assert.equal(xa.sent.length, 1)
  assert.equal(lines(a).length, 0)

  // 有钩子的：拦过一次就放行，轮后不再另开一轮
  const b = heard()
  const xb = setup(b)
  const hook = async () => (await xb.drive.beforeEnd(b.id, {})) as { block: boolean; why: string }
  assert.deepEqual([(await hook()).block, (await hook()).why], [true, 'user-heard'])
  assert.equal((await hook()).block, false)
  await xb.end()
  assert.deepEqual(xb.sent, [])
  assert.equal(lines(b).length, 0)

  // Agent 照他说的把推送标成进行中：回到平常那一套，点名催
  const c = heard()
  c.plans[0].heardAt = undefined
  const xc = setup(c)
  await xc.end()
  assert.match(xc.sent[0], /「推送」/)
})

test('用户在停点上回了话、名下有子对话等着收：按他每句话只中性地问一次，不替他说「先处理」；他说了合回来、它只应一声的不会互相等住', async () => {
  const { releaseAskFirst } = await import('../../shared/plan/ask-first.ts')
  const boss = () => {
    const wait = { kind: 'child', ref: 'k', label: '登录', state: 'waiting' }
    const tk = conv({ plans: [{ ...plan({ ...step('登录', 'waiting'), waits: [wait] })[0], heardAt: at }] })
    const kid = conv({ parentTaskId: tk.id, title: '登录', child: { wrapRequest: { state: 'requested', at } } })
    return { tk, x: setup(tk, [kid]) }
  }
  // 没有钩子的 CLI：轮后问一次；他又说了一句，再按这一句问一次
  const a = boss()
  await a.x.end()
  await a.x.end()
  assert.equal(a.x.sent.length, 1)
  assert.match(a.x.sent[0], /「登录」.*finish_child[^]*按他说的做[^]*没说要合的先不合/)
  assert.doesNotMatch(a.x.sent[0], /直接调用工具处理/)
  say(a.tk)
  releaseAskFirst(a.tk as never)
  await a.x.end()
  await a.x.end()
  assert.equal(a.x.sent.length, 2)
  assert.equal(lines(a.tk).length, 0)

  // 有钩子的：拦一次就放行，轮后不再另开一轮；它动过计划以后照常催
  const b = boss()
  const hook = async () => ((await b.x.drive.beforeEnd(b.tk.id, {})) as { block: boolean; why: string }).why
  assert.deepEqual([await hook(), await hook()], ['user-heard', 'plan-not-stalled'])
  await b.x.end()
  assert.deepEqual([b.x.sent.length, lines(b.tk).length], [0, 0])
  b.tk.plans[0].heardAt = undefined
  assert.equal(await hook(), 'wrap-pending')
})
