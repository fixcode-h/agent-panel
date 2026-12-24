/**
 * 用户结束了计划里等的一次工作流运行（shared/plan/ask-first.ts、settle.ts）：计划停在「先问用户」，
 * 推步骤、每轮提示、end_turn、重启恢复都不替他往下做；用户发话解除，再接着跑那次运行也解除。运行：npm run test:unit
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import type { Task } from '../schema.ts'
import { planAsk } from '../drive.ts'
import { endTurnCheck, END_REJECTED, END_WAITING } from '../end-turn.ts'
import { rearmWait, resumeNote } from '../resume-kids.ts'
import { planStalled, restartInterrupted, restartUnfinished } from '../task.ts'
import { askFirst, askFirstText, heardUser, holdForUser, justHeard, releaseAskFirst, unfollow } from './ask-first.ts'
import { activePlan, applyPlan, bindWait, needsFix, planNotice, planNowText, settleWait } from './index.ts'
import { newPace, planPaceHint } from './pace.ts'

const T = (m: number) => `2026-12-20T08:${String(m).padStart(2, '0')}:00.000Z`
type Steps = Parameters<typeof applyPlan>[1]['steps']

/** 一个停下来的对话，第一步等着 refs 这几次运行 */
function conv(steps: Steps, refs: Record<string, string> = { A: '登录页' }, wrap?: 'push') {
  const task = {
    id: 'boss',
    title: 'boss',
    mode: 'agent',
    status: 'done',
    awaitingUser: true,
    working: false,
    requests: [],
    messages: [],
    steps: [],
    plans: [],
    changes: [],
    turns: [],
    runs: [],
    turnEnds: [],
    createdAt: T(0),
    updatedAt: T(0),
  } as unknown as Task
  applyPlan(task, { steps }, T(0), wrap)
  for (const [ref, label] of Object.entries(refs))
    bindWait(task, task.plans[0].steps[0].id, { kind: 'workflow', ref, label }, T(0))
  return task
}
const end = (task: Task, ref: string, m = 5) => settleWait(task, 'workflow', ref, false, T(m), 'stopped')
const stepsOf = (task: Task) => task.plans.at(-1)!.steps.map((s) => [s.title, s.status])

test('后面还有收尾要做：停在先问用户，不推、不催、不写「下一步是推送」，end_turn 照收，重启后不当成没干完', () => {
  const task = conv([{ title: '做登录页' }], undefined, 'push')
  end(task, 'A')
  const [first, push] = activePlan(task)!.steps
  assert.equal(askFirst(task)?.title, '做登录页')
  assert.deepEqual([first.status, first.note, needsFix(first)], ['waiting', '用户结束了这次运行，没做完', false])
  assert.deepEqual([push.wrapUp, push.status], ['push', 'pending'])
  assert.equal(planStalled(task), false)
  assert.equal(planPaceHint(task, 'edit', newPace(), 1), '')
  assert.match(planNowText(task), /先问用户[\s\S]*不要提交、推送、合并/)
  assert.doesNotMatch(planNowText(task) + planNotice(task), /下一步是|接着做「/)
  const r = endTurnCheck(task, 'done', '')
  assert.ok(r.ok && r.info.startsWith(END_WAITING), r.info)
  assert.deepEqual([restartInterrupted(task), restartUnfinished(task)], [false, false])

  // Agent 重交计划时漏写这一步、另加一步推送：停点还在
  applyPlan(task, { steps: [{ title: '推送' }] }, T(6), 'push')
  assert.ok(askFirst(task))
  assert.equal(planStalled(task), false)
})

test('用户发话：停点解除，那一步算不做了，面板照常接着推；没能交给 Agent 的放回去', () => {
  const task = conv([{ title: '做登录页' }, { title: '写说明' }])
  end(task, 'A')
  assert.equal(releaseAskFirst(task, { now: T(7), since: T(4) }), undefined, '停下以前说的话不算')
  const undo = releaseAskFirst(task, { now: T(7) })
  assert.ok(undo)
  assert.equal(askFirst(task), undefined)
  assert.deepEqual(stepsOf(task), [
    ['做登录页', 'skipped'],
    ['写说明', 'pending'],
  ])
  assert.equal(planStalled(task), true, '解除以后不能一直卡着')
  undo()
  assert.equal(askFirst(task)?.title, '做登录页')
  assert.deepEqual(stepsOf(task)[0], ['做登录页', 'waiting'])
})

test('几次运行挂同一步：没有真失败的按用户结束算、写明哪个做完了；有真失败的才要修，只列真失败的', () => {
  const both = { A: '登录页', B: '注册页' }
  const note = (task: Task) => task.plans[0].steps[0].note
  // 先后两种顺序说的是同一句
  for (const order of ['AB', 'BA']) {
    const task = conv([{ title: '两页一起做' }, { title: '写说明' }], both)
    for (const ref of order)
      if (ref === 'A') end(task, 'A')
      else settleWait(task, 'workflow', 'B', true, T(5))
    assert.equal(note(task), '用户结束了这次运行，没做完：「登录页」；做完了的：「注册页」', order)
    assert.ok(askFirst(task))
  }
  const all = conv([{ title: '两页一起做' }, { title: '写说明' }], both)
  end(all, 'A')
  end(all, 'B')
  assert.equal(note(all), '用户结束了这次运行，没做完：「登录页」、「注册页」')
  assert.equal(needsFix(all.plans[0].steps[0]), false)

  const mixed = conv([{ title: '两页一起做' }, { title: '写说明' }], both)
  end(mixed, 'A')
  settleWait(mixed, 'workflow', 'B', false, T(6))
  assert.equal(needsFix(mixed.plans[0].steps[0]), true)
  assert.match(note(mixed), /注册页/)
  assert.doesNotMatch(note(mixed), /登录页/)
})

test('收尾步骤等的运行被结束：不标成跳过，用户发话后回到进行中、收尾要做什么还写着', () => {
  const task = conv([{ title: '改登录页' }], {}, 'push')
  const [first, push] = task.plans[0].steps
  applyPlan(task, { partial: true, steps: [{ id: first.id, title: first.title, status: 'done' }] }, T(1), 'push')
  const before = push.note
  bindWait(task, push.id, { kind: 'workflow', ref: 'A', label: '收尾评审' }, T(2))
  end(task, 'A')
  assert.deepEqual([push.status, task.plans[0].doneAt], ['waiting', ''])
  assert.equal(planStalled(task), false)
  releaseAskFirst(task, { now: T(7) })
  assert.deepEqual([push.status, push.note], ['running', before])
  assert.equal(task.plans[0].doneAt, '')
})

test('结束的是计划里的唯一一步：计划收起，Agent 自己另开一份去推送照样先问；用户发话后不再拦', () => {
  const task = conv([{ title: '做登录页' }])
  end(task, 'A')
  assert.deepEqual([stepsOf(task)[0][1], !!task.plans[0].doneAt], ['skipped', true])
  applyPlan(task, { steps: [{ title: '推送' }] }, T(6))
  assert.equal(planStalled(task), false)
  releaseAskFirst(task, { now: T(7) })
  assert.equal(planStalled(task), true)
})

test('子步骤等的运行被结束：用户发话后主步骤不留在「等待中」', () => {
  const task = conv([{ title: '做两页', children: [{ title: '登录页' }, { title: '注册页' }] }], {})
  const [login, reg] = task.plans[0].steps[0].children
  bindWait(task, login.id, { kind: 'workflow', ref: 'A', label: '登录页' }, T(1))
  end(task, 'A')
  assert.equal(planStalled(task), false)
  releaseAskFirst(task, { now: T(7) })
  assert.deepEqual([login.status, reg.status], ['skipped', 'pending'])
  assert.notEqual(task.plans[0].steps[0].status, 'waiting')
  assert.equal(planStalled(task), true)
})

test('结束以后又接着跑：那一步回到等待中、停点撤掉，跑完照常收口；只剩它一步收起过的计划重新打开', () => {
  for (const more of [[], [{ title: '写说明' }]]) {
    const task = conv([{ title: '做登录页' }, ...more])
    end(task, 'A')
    // 用户先说了一句「再做一次」，或者没说直接在流程图里退回
    if (more.length) releaseAskFirst(task, { now: T(6) })
    assert.equal(rearmWait(task, 'workflow', 'A', T(7)), true)
    const step = task.plans[0].steps[0]
    assert.deepEqual([step.status, step.note, askFirst(task), task.plans[0].doneAt], ['waiting', '', undefined, ''])
    assert.equal(rearmWait(task, 'workflow', 'A', T(8)), false)
    settleWait(task, 'workflow', 'A', true, T(9))
    assert.equal(step.status, 'done')
  }
  // Agent 自己标了不做的不替它打开
  const task = conv([{ title: '做登录页' }, { title: '写说明' }])
  settleWait(task, 'workflow', 'A', false, T(5))
  applyPlan(
    task,
    { partial: true, steps: [{ id: task.plans[0].steps[0].id, title: '做登录页', status: 'skipped' }] },
    T(6),
  )
  rearmWait(task, 'workflow', 'A', T(7))
  assert.equal(task.plans[0].steps[0].status, 'skipped')
})

test('用户只回了一句：面板不点名催下一步，只中性地问一次；Agent 照着动了计划、或者他点的是「继续执行」，才照常催', () => {
  const held = () => {
    const task = conv([{ title: '做登录页' }], undefined, 'push')
    end(task, 'A')
    return task
  }
  const push = /推送到远端/
  const task = held()
  releaseAskFirst(task, { now: T(7) })
  assert.equal(justHeard(task), T(7))
  // 每轮提示、中途提醒、收尾、重启恢复、面板自己接着跑的说明：都不替他说「继续」
  assert.match(planNowText(task), /按他说的做/)
  assert.doesNotMatch(planNowText(task), push)
  assert.equal(planPaceHint(task, 'edit', newPace(), 1), '')
  assert.deepEqual([restartInterrupted(task), restartUnfinished(task)], [false, false])
  assert.match(resumeNote(task), /按他说的做/)
  assert.doesNotMatch(resumeNote(task), /接着做，已经完成的不要重做/)
  const r = endTurnCheck(task, 'done', '')
  assert.ok(r.ok && r.info.startsWith(END_WAITING), r.info)
  const ask = planAsk(task, activePlan(task)!)
  assert.equal(ask.once, true)
  for (const text of [ask.nudge, ask.block]) {
    assert.match(text, /按他说的做/)
    assert.doesNotMatch(text, push)
  }

  // Agent 把推送标成进行中：他说的是「继续」，回到平常那一套
  const id = task.plans[0].steps[1].id
  const title = task.plans[0].steps[1].title
  applyPlan(task, { partial: true, steps: [{ id, title, status: 'running' }] }, T(8), 'push')
  assert.equal(justHeard(task), '')
  assert.equal(planAsk(task, activePlan(task)!).once, false)
  assert.match(planAsk(task, activePlan(task)!).nudge, push)
  assert.equal(restartUnfinished(task), true)
  const no = endTurnCheck(task, 'done', '')
  assert.ok(!no.ok && no.info.startsWith(END_REJECTED), no.info)

  // 点「继续执行」是明确要接着做；没开起来放回去，回到停着
  const go = held()
  const undo = releaseAskFirst(go, { now: T(7), go: true })
  assert.deepEqual([justHeard(go), askFirst(go)], ['', undefined])
  assert.match(planAsk(go, activePlan(go)!).nudge, push)
  undo!()
  assert.ok(askFirst(go))
  // 先问了一句、再点「继续执行」：一样是接着做；没开起来又变回「刚回话」
  releaseAskFirst(go, { now: T(8) })
  const back = releaseAskFirst(go, { now: T(9), go: true })
  assert.equal(justHeard(go), '')
  back!()
  assert.equal(justHeard(go), T(8))
})

test('用户说了「继续」、Agent 动过计划，又把这句撤回：他同意往下做不算数了，不点名催下一步；撤的是后面的话照旧', () => {
  const task = conv([{ title: '做登录页' }], undefined, 'push')
  end(task, 'A')
  // 先只问了一句，停点这时就解除了；后来才说「继续」
  releaseAskFirst(task, { now: T(6) })
  releaseAskFirst(task, { now: T(7) })
  assert.equal(justHeard(task), T(7))
  const { id, title } = task.plans[0].steps[1]
  const go = (tk: Task, m: number) => applyPlan(tk, { steps: [{ id, title, status: 'running' }], partial: true }, T(m))
  go(task, 8)
  assert.equal(justHeard(task), '')
  assert.equal(justHeard({ plans: unfollow(task.plans, T(9)) }), '')
  const back = { ...task, plans: unfollow(task.plans, T(7)) }
  assert.ok(justHeard(back))
  assert.doesNotMatch(planAsk(back, activePlan(back)!).block, /推送到远端/)
  // 重新说了「继续」、它又把同一步标成进行中：接着正常推；再撤回一次照样认得出
  releaseAskFirst(back, { now: T(10) })
  go(back, 11)
  assert.equal(justHeard(back), '')
  const once = unfollow(back.plans, T(10))
  assert.ok(justHeard({ plans: once }))
  assert.equal(once[0].steps[1].status, 'pending')
  // 更早就在做的不退回：退了看不出做了一半，会从头再做
  assert.equal(unfollow([{ ...back.plans[0], followedAt: T(12) }], T(12))[0].steps[1].status, 'running')
})

test('面板自己接着跑的那段说明：停着时只叫它说完话、问用户，不叫它接着做计划；平常照旧', () => {
  const task = conv([{ title: '做登录页' }], undefined, 'push')
  assert.match(resumeNote(task), /先看计划里没做完的步骤接着做/)
  end(task, 'A')
  assert.doesNotMatch(resumeNote(task), /先看计划里没做完的步骤接着做/)
  assert.match(resumeNote(task), /先问用户[\s\S]*不要提交、推送、合并[\s\S]*只把上一轮没说完的话说完/)
})

test('交到 Agent 手上的话，只有用户亲口说的才解除停点', () => {
  const msg = { role: 'user', at: T(6) } as Parameters<typeof heardUser>[1]
  const parent = { rel: 'parent', kind: 'task', id: 'top', title: '' } as (typeof msg)['peer']
  const task = conv([{ title: '做登录页' }], undefined, 'push')
  end(task, 'A')
  for (const other of [
    { ...msg, panel: 'background' },
    { ...msg, peer: parent },
    { ...msg, at: T(4) },
  ])
    heardUser(task, other as typeof msg)
  assert.ok(askFirst(task), '后台结果、父对话来的信、停下以前说的')
  heardUser(task, msg)
  assert.equal(askFirst(task), undefined)
})

test('被结束的运行不在计划里：停点临时挂在别的步骤上，不点名那一步，用户发话后放回原来的样子', () => {
  const hung = (over: NonNullable<Steps>[number]) => {
    const task = conv([{ title: '写说明', ...over }, { title: '发布' }], {})
    holdForUser(task, [], T(5))
    const step = task.plans[0].steps[0]
    assert.deepEqual([askFirst(task)?.title, step.status], ['写说明', 'waiting'])
    assert.doesNotMatch(askFirstText(step), /写说明/, '被结束的不是它')
    return { task, step }
  }
  const a = hung({})
  releaseAskFirst(a.task, { now: T(7) })
  assert.deepEqual([a.step.status, a.step.startedAt], ['pending', ''])

  const b = hung({ status: 'running' })
  releaseAskFirst(b.task, { now: T(7) })
  assert.equal(b.step.status, 'running')

  // 它自己在等子对话：停着的时候子对话先合回来了，发话以后是做完，不是又变回进行中
  for (const back of [true, false]) {
    const task = conv([{ title: '写说明' }, { title: '发布' }], {})
    const step = task.plans[0].steps[0]
    bindWait(task, step.id, { kind: 'child', ref: 'k', label: '说明' }, T(1))
    holdForUser(task, [], T(5))
    if (back) settleWait(task, 'child', 'k', true, T(6))
    assert.equal(step.status, 'waiting', '停点还在')
    releaseAskFirst(task, { now: T(7) })
    assert.equal(step.status, back ? 'done' : 'waiting')
  }
})

test('用户说「继续」以后 Agent 在同一步另起一次：挂得上，跑完照常收口；它自己标了不做的还是不收', () => {
  const wait = { kind: 'workflow', ref: 'B', label: '登录页' } as const
  const task = conv([{ title: '做登录页' }, { title: '写说明' }])
  end(task, 'A')
  releaseAskFirst(task, { now: T(6) })
  const step = task.plans[0].steps[0]
  assert.match(bindWait(task, step.id, wait, T(7)), /已标成等待中/)
  assert.deepEqual([step.status, step.note, justHeard(task)], ['waiting', '', ''])
  settleWait(task, 'workflow', 'B', true, T(9))
  assert.equal(step.status, 'done')

  // 用户还没回话它就另起了一次：停点还在，回话以后按这一次的结果收
  const early = conv([{ title: '做登录页' }, { title: '写说明' }])
  end(early, 'A')
  bindWait(early, early.plans[0].steps[0].id, wait, T(6))
  settleWait(early, 'workflow', 'B', true, T(7))
  assert.equal(askFirst(early)?.title, '做登录页')
  releaseAskFirst(early, { now: T(8) })
  assert.deepEqual([early.plans[0].steps[0].status, early.plans[0].steps[0].note], ['done', ''])

  // 子步骤：主步骤已经跟着收完了，一起打开
  const two = conv([{ title: '两页', children: [{ title: '登录页' }, { title: '注册页' }] }, { title: '写说明' }], {})
  const [login, reg] = two.plans[0].steps[0].children
  bindWait(two, login.id, { kind: 'workflow', ref: 'A', label: '登录页' }, T(1))
  const regDone = [
    { id: login.id, title: login.title },
    { id: reg.id, title: reg.title, status: 'done' as const },
  ]
  const both = { id: two.plans[0].steps[0].id, title: '两页', children: regDone }
  applyPlan(two, { partial: true, steps: [both] }, T(2))
  end(two, 'A')
  releaseAskFirst(two, { now: T(6) })
  assert.equal(two.plans[0].steps[0].status, 'done')
  bindWait(two, login.id, wait, T(7))
  assert.deepEqual([login.status, two.plans[0].steps[0].status], ['waiting', 'waiting'])

  const no = conv([{ title: '做登录页', status: 'skipped' }, { title: '写说明' }], {})
  assert.match(bindWait(no, no.plans[0].steps[0].id, wait, T(7)), /已经结束（跳过）/)
})
