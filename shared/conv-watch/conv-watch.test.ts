/**
 * 对话之间的等待（ADR 0098）：条件判定、查环、等祖先的死锁、登记前的核对、收口和交给 Agent 的话。
 * 运行：npm run test:unit
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import { judgeWait, type TargetView } from './conditions.ts'
import { cyclePath, waitEdges } from './graph.ts'
import { activeWait, endWait, pushWait, trimWaits, waitersOf, wakeLetter, type ConvWait } from './index.ts'
import { pickTarget, prepareWait, type WaitCandidate } from './register.ts'
import { targetView } from './view.ts'

const SINCE = '2026-12-06T10:00:00.000Z'
const view = (id: string, x: Partial<TargetView> = {}): TargetView => ({
  id,
  title: id.toUpperCase(),
  state: 'running',
  child: true,
  ...x,
})
const wait = (x: Partial<ConvWait> = {}): ConvWait => ({
  id: 'w1',
  targets: [{ id: 'a', title: 'A' }],
  until: ['done'],
  step: '',
  mode: 'all',
  planStep: '',
  since: SINCE,
  reason: '',
  then: 'wake',
  by: 'agent',
  state: 'waiting',
  marks: [],
  note: '',
  ...x,
})
const views = (...v: TargetView[]) => new Map(v.map((x) => [x.id, x]))

test('子对话的完成按合回或置完成算，顶层按 convState', () => {
  assert.equal(judgeWait(wait(), views(view('a', { state: 'done' }))).kind, 'pending')
  assert.equal(judgeWait(wait(), views(view('a', { mergedAt: SINCE }))).kind, 'met')
  assert.equal(judgeWait(wait(), views(view('a', { resolved: true }))).kind, 'met')
  assert.equal(judgeWait(wait(), views(view('a', { child: false, state: 'done' }))).kind, 'met')
})

test('事件类条件只认登记之后发生的', () => {
  const w = wait({ until: ['turn_end'] })
  assert.equal(judgeWait(w, views(view('a', { turnDoneAt: '2026-12-06T09:00:00.000Z' }))).kind, 'pending')
  assert.equal(judgeWait(w, views(view('a', { turnDoneAt: '2026-12-06T10:05:00.000Z' }))).kind, 'met')
  const r = wait({ until: ['report'] })
  assert.equal(judgeWait(r, views(view('a', { reportAt: '2026-12-06T10:01:00.000Z' }))).kind, 'met')
})

test('删了、停下不会回来的等不到；失败先挂着等宽限期', () => {
  const gone = judgeWait(wait(), views(view('a', { gone: true })))
  assert.equal(gone.kind, 'never')
  assert.equal(judgeWait(wait(), new Map()).kind, 'never', '找不到记录按删了算')
  const failed = judgeWait(wait(), views(view('a', { state: 'failed' })))
  assert.equal(failed.kind, 'pending')
  assert.ok(failed.kind === 'pending' && failed.failedHold)
  // 等它失败的不受影响
  assert.equal(judgeWait(wait({ until: ['failed'] }), views(view('a', { state: 'failed' }))).kind, 'met')
})

test('all / any', () => {
  const two = {
    targets: [
      { id: 'a', title: 'A' },
      { id: 'b', title: 'B' },
    ],
  }
  const v = views(view('a', { mergedAt: SINCE }), view('b'))
  assert.equal(judgeWait(wait(two), v).kind, 'pending')
  assert.equal(judgeWait(wait({ ...two, mode: 'any' }), v).kind, 'met')
  const gone = views(view('a', { gone: true }), view('b'))
  assert.equal(judgeWait(wait(two), gone).kind, 'never', 'all：有一个等不到就整条等不到')
  assert.equal(judgeWait(wait({ ...two, mode: 'any' }), gone).kind, 'pending', 'any：还有一个能等')
})

test('计划某一步完成：按标题或 id 认', () => {
  const steps = [{ id: 's2', title: '改接口', status: 'done' }]
  assert.equal(judgeWait(wait({ until: ['step'], step: '改接口' }), views(view('a', { steps }))).kind, 'met')
  assert.equal(judgeWait(wait({ until: ['step'], step: 's2' }), views(view('a', { steps }))).kind, 'met')
  assert.equal(judgeWait(wait({ until: ['step'], step: '写测试' }), views(view('a', { steps }))).kind, 'pending')
})

test('查环：A 等 B、B 等 C，C 再等 A 成环', () => {
  const tasks = [
    { id: 'A', watch: { waits: [wait({ targets: [{ id: 'B', title: '' }] })] } },
    { id: 'B', watch: { waits: [wait({ targets: [{ id: 'C', title: '' }] })] } },
  ]
  const edges = waitEdges(tasks)
  assert.deepEqual(cyclePath('C', ['A'], edges), ['C', 'A', 'B', 'C'])
  assert.equal(cyclePath('D', ['A'], edges), undefined)
  // 结束的不算边
  const ended = waitEdges([{ id: 'A', watch: { waits: [wait({ state: 'met', targets: [{ id: 'B', title: '' }] })] } }])
  assert.equal(ended.size, 0)
})

const cand = (id: string, rel: WaitCandidate['rel'], x: Partial<TargetView> = {}): WaitCandidate => ({
  rel,
  view: view(id, { title: `标题${id}`, ...x }),
})
const prep = (
  input: Partial<Parameters<typeof prepareWait>[0]['input']>,
  x: Partial<Parameters<typeof prepareWait>[0]> = {},
) =>
  prepareWait({
    waiterId: 'me',
    input: { targets: ['a'], until: [], reason: '要用它的接口', ...input },
    candidates: [cand('a', 'sibling'), cand('b', 'sibling'), cand('p', 'ancestor', { child: false })],
    edges: new Map(),
    open: 0,
    max: 1,
    defaultTimeoutMin: 0,
    now: SINCE,
    id: 'w-x',
    ...x,
  })

test('登记：认对象（id、标题、包含）、默认等完成、超时', () => {
  const r = prep({ targets: ['标题a'], timeoutMin: 30 })
  assert.ok(r.ok)
  assert.deepEqual(r.wait.until, ['done'])
  assert.equal(r.wait.timeoutAt, '2026-12-06T10:30:00.000Z')
  assert.equal(r.verdict.kind, 'pending')
  assert.equal(pickTarget('标题', [cand('a', 'sibling'), cand('b', 'sibling')]).hit, undefined, '对上好几个时不猜')
  assert.match(pickTarget('标题', [cand('a', 'sibling'), cand('b', 'sibling')]).info ?? '', /a｜标题a/)
})

test('登记：拒绝自己、不认识的条件、等上级完成、顶层没有合回、成环、超件数', () => {
  assert.equal(prep({ targets: ['me'] }, { candidates: [cand('me', 'sibling')] }).ok, false)
  assert.match((prep({ until: ['ready'] }) as { info: string }).info, /不认识的条件/)
  assert.match((prep({ targets: ['p'] }) as { info: string }).info, /上级/)
  assert.equal(prep({ targets: ['p'], until: ['turn_end'] }).ok, true, '等上级说完这一轮可以')
  assert.match((prep({ targets: ['p'], until: ['merged'] }) as { info: string }).info, /顶层对话/)
  assert.match((prep({ until: ['step'] }) as { info: string }).info, /wait\.step/)
  assert.match((prep({}, { edges: new Map([['a', ['me']]]) }) as { info: string }).info, /互相等住/)
  assert.match((prep({}, { open: 1 }) as { info: string }).info, /wait_cancel/)
})

test('登记时已经到了：返回 met，不用挂', () => {
  const r = prep({}, { candidates: [cand('a', 'sibling', { mergedAt: SINCE })] })
  assert.ok(r.ok && r.verdict.kind === 'met')
})

test('挂上、收口、历史只留最近几条、在等它的对话', () => {
  const tk: { id: string; title: string; watch?: { waits: ConvWait[] } } = { id: 'me', title: '我' }
  pushWait(tk, wait())
  assert.equal(activeWait(tk)?.id, 'w1')
  assert.deepEqual(
    waitersOf([tk], 'a').map((x) => x.id),
    ['me'],
  )
  assert.ok(endWait(tk, 'w1', 'met', '到了', SINCE))
  assert.equal(endWait(tk, 'w1', 'met'), undefined, '已经收口的不再收口')
  assert.equal(activeWait(tk), undefined)
  assert.equal(waitersOf([tk], 'a').length, 0)
  const many = Array.from({ length: 15 }, (_, i) =>
    wait({ id: `w${i}`, state: 'met', endedAt: `2026-12-06T10:${String(i).padStart(2, '0')}:00.000Z` }),
  )
  assert.equal(trimWaits([wait({ id: 'open' }), ...many]).length, 11)
})

test('交给 Agent 的话：固定中文，说清等了什么、怎么接着做', () => {
  const w = wait()
  assert.match(
    wakeLetter(w, 'met', { info: '「A」最后说：改好了', released: ['改调用方'], now: Date.parse(SINCE) + 5 * 60_000 }),
    /已经到了（等了 5 分钟）.*改调用方.*改好了/s,
  )
  assert.match(wakeLetter(w, 'unreachable', { info: '「A」已经删除' }), /等不到了.*已经删除/)
  assert.match(wakeLetter(w, 'forced'), /以用户说的为准/)
})

test('targetView：计划步骤从新到旧摊平，归档算没了', () => {
  const v = targetView(
    {
      id: 'a',
      title: 'A',
      parentTaskId: 'p',
      resolved: false,
      turnDoneAt: '',
      updatedAt: SINCE,
      archived: true,
      status: 'stopped',
      steps: [],
      plans: [],
    } as never,
    'stopped',
  )
  assert.equal(v.gone, true)
  assert.equal(v.child, true)
})
