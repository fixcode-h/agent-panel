import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  childAutoAskWaiting,
  childIdleAsk,
  childSelfDrives,
  CHILD_IDLE_ASK_MAX,
  planStalled,
  wrapUpPending,
} from '../task.ts'
import { MERGE_STALL_REPORTS, nextMergeStall, turnSettled } from '../merge-stall.ts'

/** 一分钟按 1 秒算：阈值、上限这些判定不用真的等几分钟 */
const unitMs = 1000
const at = (ms: number) => new Date(ms).toISOString()
const now = Date.parse(at(100_000))
const ask = (x: Parameters<typeof childIdleAsk>[0]) => childIdleAsk({ unitMs, ...x }, now)

test('没到阈值不问，到了才问', () => {
  const lastActivityAt = at(now - 2900)
  assert.deepEqual(ask({ minutes: 3, working: true, lastActivityAt }), {
    ask: false,
    reason: 'too-soon',
    idleMs: 2900,
    count: 0,
  })
  assert.deepEqual(ask({ minutes: 3, working: true, lastActivityAt: at(now - 3000) }), {
    ask: true,
    idleMs: 3000,
    count: 1,
  })
})

test('0 关闭自动询问', () => {
  const r = ask({ minutes: 0, working: true, lastActivityAt: at(now - 3600_000) })
  assert.equal(r.ask, false)
  assert.equal(r.reason, 'off')
})

test('没在执行（等下一句、已经停下）不问', () => {
  const r = ask({ minutes: 3, working: false, lastActivityAt: at(now - 3600_000) })
  assert.equal(r.ask, false)
  assert.equal(r.reason, 'not-running')
})

test('等用户、等后台命令这类能解释的等待不问', () => {
  for (const wait of [
    { kind: 'answer' as const, n: 1 },
    { kind: 'confirm' as const, n: 1 },
    { kind: 'background' as const, n: 1 },
    { kind: 'helpers' as const, list: ['子任务'] },
    { kind: 'workflow' as const },
  ]) {
    const r = ask({ minutes: 3, working: true, lastActivityAt: at(now - 3600_000), wait })
    assert.equal(r.ask, false, `${wait.kind} 不该问`)
    assert.equal(r.reason, 'waiting')
  }
})

test('同一个静默期里每隔阈值才问一次', () => {
  const autoAsk = { at: at(now - 2000), count: 1 }
  const r = ask({ minutes: 3, working: true, lastActivityAt: at(now - 60_000), autoAsk })
  assert.equal(r.ask, false)
  assert.equal(r.reason, 'too-soon')
  assert.equal(r.idleMs, 2000)
  // 询问本身把最后活动时间刷新成询问时间时，也从询问时间往后算
  const same = ask({ minutes: 3, working: true, lastActivityAt: autoAsk.at, autoAsk })
  assert.equal(same.ask, false)
  assert.equal(same.idleMs, 2000)
})

test('问过还是没有输出：满阈值再问，最多 3 次后停手', () => {
  const base = { minutes: 3, working: true, lastActivityAt: at(now - 60_000) }
  assert.equal(ask({ ...base, autoAsk: { at: at(now - 3000), count: 1 } }).count, 2)
  assert.equal(ask({ ...base, autoAsk: { at: at(now - 3000), count: 2 } }).count, CHILD_IDLE_ASK_MAX)
  const over = ask({ ...base, autoAsk: { at: at(now - 3000), count: CHILD_IDLE_ASK_MAX } })
  assert.equal(over.ask, false)
  assert.equal(over.reason, 'limit')
})

test('子对话有了新的输出：次数清零、重新计时', () => {
  const autoAsk = { at: at(now - 10_000), count: CHILD_IDLE_ASK_MAX }
  const r = ask({ minutes: 3, working: true, lastActivityAt: at(now - 3000), autoAsk })
  assert.equal(r.ask, true)
  assert.equal(r.count, 1)
})

test('没有最后活动时间时不猜，按没到阈值处理', () => {
  const r = ask({ minutes: 3, working: true })
  assert.equal(r.ask, false)
  assert.equal(r.reason, 'too-soon')
})

test('询问之后还没有新输出才算「等回复」', () => {
  const autoAsk = { at: at(now), count: 1 }
  assert.equal(childAutoAskWaiting({ autoAsk, lastActivityAt: at(now) }), true)
  assert.equal(childAutoAskWaiting({ autoAsk, lastActivityAt: at(now - 1) }), true)
  assert.equal(childAutoAskWaiting({ autoAsk, lastActivityAt: at(now + 1) }), false)
  assert.equal(childAutoAskWaiting({}), false)
})

test('这一轮收不下、已经撤掉的询问不算在等回复', () => {
  const autoAsk = { at: at(now), count: 1, held: true }
  assert.equal(childAutoAskWaiting({ autoAsk, lastActivityAt: at(now) }), false)
})

test('这一轮说完了、计划没做完也没在等别的：算停住了（面板推它接着做），在等别人、只剩合回都不算', () => {
  const plan = (steps: { status: string; waits?: { state: string }[]; wrapUp?: string }[]) =>
    ({
      working: false,
      steps: [],
      plans: [
        {
          id: 'p',
          title: '',
          steps: steps.map((s, i) => ({ id: String(i), title: `第 ${i} 步`, waits: [], children: [], ...s })),
        },
      ],
    }) as unknown as Parameters<typeof planStalled>[0]
  // 用户报过：子对话只回了一句「先跑类型检查」就收尾，计划 1/8，父对话等它、它等下一句
  const stalled = plan([{ status: 'done' }, { status: 'running' }, { status: 'pending' }])
  assert.equal(planStalled(stalled), true)
  // 在等孙对话、已经请父对话收尾、计划做完了：是在等别人，不算停住
  assert.equal(planStalled(plan([{ status: 'done' }, { status: 'waiting', waits: [{ state: 'waiting' }] }])), false)
  assert.equal(
    planStalled({ ...stalled, child: { wrapRequest: { state: 'requested', at: '', note: '' } } } as typeof stalled),
    false,
  )
  assert.equal(planStalled(plan([{ status: 'done' }])), false)
  // 只剩面板加的「合回」那一步：归「催它 submit_merge」管
  assert.equal(planStalled(plan([{ status: 'done' }, { status: 'pending', wrapUp: 'merge' }])), false)
  assert.equal(planStalled({ ...stalled, working: true }), false)
  // 要修的步骤（等的结果没成功，退回进行中）也算没做完：一轮结束停在这里要推它先修（用户报过计划失败后对话不继续）
  assert.equal(
    planStalled(
      plan([
        { status: 'done' },
        { status: 'running', note: '需要修复：等的结果没成功：e2e', waits: [{ state: 'failed' }] } as never,
      ]),
    ),
    true,
  )
})

test('子对话计划没做完时先不报父对话：只在面板会推它、或在等父对话安排修复时（用户 2026-11-12 报）', () => {
  const plan = (steps: { status: string; waits?: { kind?: string; state: string }[] }[]) =>
    ({
      working: false,
      steps: [],
      plans: [
        {
          id: 'p',
          title: '',
          steps: steps.map((s, i) => ({ id: String(i), title: `第 ${i} 步`, waits: [], children: [], ...s })),
        },
      ],
    }) as unknown as Parameters<typeof childSelfDrives>[0]
  // 面板会推它：不报，它自己接着做
  assert.equal(childSelfDrives(plan([{ status: 'done' }, { status: 'running' }])), true)
  // 实际现场：一步还挂着等一个早被终止的子任务，另一步「进行中」——面板不推它，必须报，不然它写给父对话的「请你编译」交不出去
  assert.equal(
    childSelfDrives(
      plan([{ status: 'waiting', waits: [{ kind: 'helper', state: 'waiting' }] }, { status: 'running' }]),
    ),
    false,
  )
  // 在等父对话安排修复：那封请求已经马上交出去了，不再补报
  assert.equal(
    childSelfDrives(
      plan([{ status: 'waiting', waits: [{ kind: 'parent', state: 'waiting' }] }, { status: 'pending' }]),
    ),
    true,
  )
})

test('只剩合回时能不能提醒它 submit_merge：保活等下一句（status 仍是 running）也算这一轮说完了', () => {
  // 实测报告问题 2：Claude Code 保活时一轮结束后 status 一直是 running，只认 done 时这条提醒永远发不出去
  assert.equal(turnSettled({ status: 'running', working: false }), true)
  assert.equal(turnSettled({ status: 'done', working: false }), true)
  assert.equal(turnSettled({ status: 'running', working: true }), false)
  // 失败、被停下的不推：要让用户看到再决定
  assert.equal(turnSettled({ status: 'failed', working: false }), false)
  assert.equal(turnSettled({ status: 'stopped', working: false }), false)
})

test('只剩合回又停下：每停一轮记一次，同一轮重复上报不多记，进度变了重新数', () => {
  // 父对话交回一次、它又停在同一处：状态和上次一样，以前被去重吞掉，父子两边都停住
  const a = nextMergeStall(undefined, 'p:3', 't1')
  assert.equal(a.n, 1)
  assert.equal(nextMergeStall(a, 'p:3', 't1').n, 1, '同一轮（收尾时又报一次）不多记')
  const b = nextMergeStall(a, 'p:3', 't2')
  assert.equal(b.n, 2)
  assert.equal(nextMergeStall(b, 'p:4', 't3').n, 1, '进度变了从头数')
  assert.ok(MERGE_STALL_REPORTS >= 2, '至少给父对话交回一次的机会')
})

test('wrapUpPending：只认请过收尾、还没被父对话处理的子对话', () => {
  const req = (state: string) => ({ state, at: '2026-11-03T00:00:00Z', note: '', tests: '', info: '' }) as never
  const kids = [
    { id: 'a', resolved: false, child: { wrapRequest: req('requested') } },
    { id: 'b', resolved: false, child: { wrapRequest: req('merging') } },
    { id: 'c', resolved: false, child: { wrapRequest: req('failed') } },
    { id: 'd', resolved: true, child: { wrapRequest: req('requested') } },
    { id: 'e', resolved: false },
  ]
  assert.deepEqual(
    wrapUpPending(kids).map((k) => k.id),
    ['a'],
  )
})

test('wrapUpPending：请过收尾后又收到父对话 / 用户的新要求，不算在等父对话收尾', () => {
  const req = { state: 'requested', at: '2026-12-08T07:03:55Z', note: '', tests: '', info: '' } as never
  const msg = (at: string, x: Record<string, unknown> = {}) => ({ id: at, role: 'user', at, text: '', ...x }) as never
  const kids = [
    // 父对话交回补充要求（交给还停着的 CLI 或插话进这一轮）：收尾请求已作废
    { id: 'a', resolved: false, child: { wrapRequest: req }, messages: [msg('2026-12-08T07:04:57Z')] },
    // 只有面板自己的提示：还在等父对话
    {
      id: 'b',
      resolved: false,
      child: { wrapRequest: req },
      messages: [msg('2026-12-08T07:04:57Z', { panel: 'nudge' })],
    },
    // 新要求在请收尾之前：还在等
    { id: 'c', resolved: false, child: { wrapRequest: req }, messages: [msg('2026-12-08T07:02:00Z')] },
  ]
  assert.deepEqual(
    wrapUpPending(kids).map((k) => k.id),
    ['b', 'c'],
  )
})
