import assert from 'node:assert/strict'
import test from 'node:test'
import { AgentInput, Workflow, type Agent, type Task } from '../shared/schema.ts'
import { convState, convStateText, newTask, taskFacts } from '../shared/task.ts'
import { activePlan, applyPlan } from '../shared/plan/index.ts'
import { runEngineTurn } from '../shared/engine/index.ts'
import type { AgentCall, EngineHost } from '../shared/engine/host.ts'
import { FlowRun } from '../shared/tasks/flow-schema.ts'
import { withWrapUp } from '../shared/flow/run-wrap.ts'
import { planTask } from '../shared/flow/index.ts'

/**
 * 项目对话：父对话直接执行、分派子对话，或者用 start_workflow 起工作流运行（不是子对话）；
 * 用的是 Agent 自己配置的能力（canPlan / canDelegate），不再有常驻编排器。
 */
const agent = (id: string, name: string, extra: Partial<Agent> = {}): Agent => ({
  ...AgentInput.parse({ name }),
  id,
  createdAt: '',
  updatedAt: '',
  ...extra,
})

const workflow = (): Workflow =>
  Workflow.parse({
    id: 'wf',
    createdAt: '',
    updatedAt: '',
    name: '执行计划',
    flows: [
      {
        id: 'main',
        name: '主流程',
        nodes: [
          { id: 'a', title: '实现', agentId: 'w', instructions: '写代码。' },
          { id: 'b', title: '验收', agentId: 'w', instructions: '验收。' },
        ],
        edges: [
          { id: 'e1', from: 'start', to: 'a' },
          { id: 'e2', from: 'a', to: 'b' },
          { id: 'e3', from: 'b', to: 'end' },
        ],
      },
    ],
  })

function host(task: Task, log: AgentCall[], runAgent: EngineHost['runAgent']): EngineHost {
  const w = workflow()
  const workers = [agent('w', '开发')]
  let n = 0
  return {
    task,
    agents: workers,
    workflows: [w],
    prompt: '做功能',
    changed: () => {},
    newId: () => `id${++n}`,
    workflowCatalog: () => [{ id: w.id, name: w.name, description: '', steps: ['实现', '验收'] }],
    resolveWorkflow: (id) => (id === w.id || !id ? { workflow: w, workflows: [w], skillSlots: {} } : undefined),
    runAgent: async (call) => {
      log.push(call)
      return runAgent(call)
    },
  }
}

/** 工作流运行（docs/openspec/changes/workflow-runs/design.md）：父对话 start_workflow 起的，面板按流程图推着走，不是子对话 */
const flowRun = (id: string, extra: Partial<Task> = {}, f: Partial<FlowRun> = {}) => {
  const w = workflow()
  return {
    ...newTask({ projectId: 'p', mode: 'workflow', prompt: '做功能' } as never, w, '', id, [w]),
    id,
    flowRun: FlowRun.parse({ owner: 'p0', workflowName: '执行计划', input: '做功能', ...f }),
    ...extra,
  } as Task
}
const nodeIds = (log: AgentCall[]) => log.filter((c) => !!c.step).map((c) => c.step!.id)

test('工作流运行：按流程图跑完，改代码的停在待合回、只读的直接完成；没有执行角色收尾那一轮', async () => {
  for (const kind of ['change', 'readonly'] as const) {
    const task = flowRun(`r-${kind}`, {}, { kind })
    const log: AgentCall[] = []
    const h = host(task, log, async (call) => ({ ok: true, text: `${call.step?.title}好了` }))
    h.workflow = workflow()
    await runEngineTurn(h)
    assert.equal(task.status, 'done')
    assert.equal(task.flowRun?.phase, kind === 'change' ? 'ready' : 'done')
    assert.deepEqual(nodeIds(log), ['a', 'b'])
    assert.equal(log.length, 2, '只跑节点，不再交给执行角色一轮')
    assert.match(task.flowRun!.summary, /验收好了/)
    assert.equal(task.runs.length, 1)
  }
})

test('工作流运行被停下：继续时从没做完的节点接着跑，还是同一次运行；谁停的记在运行上', async () => {
  const task = flowRun('r2')
  const log: AgentCall[] = []
  let stopB = true
  const h = host(task, log, async (call) => {
    if (call.step?.id === 'b' && stopB) {
      stopB = false
      return { ok: false, stopped: true, error: '' }
    }
    return { ok: true, text: `${call.step?.title}好了` }
  })
  h.workflow = workflow()
  h.stopReason = () => 'parent'
  await runEngineTurn(h)
  assert.equal(task.status, 'stopped')
  assert.equal(task.flowRun?.phase, 'running')
  assert.equal(task.flowRun?.pausedBy, 'parent', '随父对话停的，父对话继续时一起拉起')

  h.resume = true
  await runEngineTurn(h)
  assert.equal(task.flowRun?.phase, 'ready')
  assert.equal(task.flowRun?.pausedBy, undefined)
  assert.equal(task.runs.length, 1, '还是同一次运行')
  assert.deepEqual(nodeIds(log), ['a', 'b', 'b'], '「实现」做完了不重跑，「验收」接着做')
})

test('工作流运行的节点失败：停在等决定；带着决定记录重跑失败的节点，再接着往下走', async () => {
  const task = flowRun('r3')
  const log: AgentCall[] = []
  let failB = true
  const h = host(task, log, async (call) => {
    if (call.step?.id === 'b' && failB) {
      failB = false
      return { ok: false, error: '验收没过' }
    }
    return { ok: true, text: `${call.step?.title}好了` }
  })
  h.workflow = workflow()
  await runEngineTurn(h)
  assert.equal(task.status, 'failed')
  assert.equal(task.flowRun?.phase, 'failed')

  // 父对话 revise_workflow 的意见记进决定记录，重跑的节点看得到
  task.flowRun!.decisions.push({ at: '', node: '验收', kind: 'back', text: '把空值也算上再验' })
  await runEngineTurn(h)
  const rerun = log.filter((c) => c.step?.id === 'b').at(-1)!
  assert.match(rerun.prompt, /这次运行里已经定下的事[\s\S]*用户退回「验收」：把空值也算上再验/)
  assert.equal(task.flowRun?.phase, 'ready')
  assert.deepEqual(nodeIds(log), ['a', 'b', 'b'])
})

test('工作流运行停在等确认时被停下：继续时直接回到确认，不重跑节点；追问只回答、不算修改', async () => {
  const w = workflow()
  w.flows[0].nodes[0].hooks.confirm = true
  const task = flowRun('r4')
  const log: AgentCall[] = []
  const h = host(task, log, async (call) => ({ ok: true, text: /问清楚/.test(call.prompt) ? '因为快' : '方案好了' }))
  h.workflow = w
  const asked: string[] = []
  let first = true
  h.confirm = async (step, text) => {
    asked.push(text)
    if (first) {
      first = false
      return null // 停下：节点停在等确认
    }
    if (asked.length === 2) return { allow: false, ask: true, answer: '为什么这么做' }
    return { allow: true }
  }
  await runEngineTurn(h)
  assert.equal(task.flowRun?.phase, 'confirm')
  assert.equal(task.steps.find((s) => s.id === 'a')?.awaitConfirm, true)
  assert.deepEqual(nodeIds(log), ['a'])

  h.resume = true
  await runEngineTurn(h)
  assert.equal(nodeIds(log).filter((id) => id === 'a').length, 2, '只多了追问那一次，结果没重做')
  assert.match(asked[2], /## 追问\n问：为什么这么做\n\n答：因为快/)
  assert.equal(task.flowRun?.phase, 'ready')
})

test('阶段报告：确认节点有 submit_report；改了决策就带着差异回到 Agent 重出一版，没改才往下走，下游拿到最终决策', async () => {
  const w = workflow()
  w.flows[0].nodes[0].hooks.confirm = true
  const task = flowRun('r-report')
  const log: AgentCall[] = []
  const report = (pick: string) => ({
    summary: '用方案 A',
    decisions: [
      {
        id: 'Q1',
        title: '路线',
        question: '',
        options: [
          { id: 'A', label: '订阅 store', note: '' },
          { id: 'B', label: '手动刷新', note: '' },
        ],
        pick,
        why: '',
        self: false,
      },
    ],
    details: '改两个文件',
    next: '',
  })
  const h = host(task, log, async (call) => {
    if (call.step?.id === 'a') {
      assert.ok(call.orch?.submitReport, '确认节点要有 submit_report')
      assert.match(call.prompt, /submit_report/)
      // 第二次是按用户的选择重出：交的 pick 是用户选的那项
      call.orch!.submitReport!(report(/改选「手动刷新」/.test(call.prompt) ? 'B' : 'A'))
    } else assert.equal(call.orch?.submitReport, undefined, '不等确认的节点没有 submit_report')
    return { ok: true, text: '边做边说的话' }
  })
  h.workflow = w
  const seen: { n: number }[] = []
  h.confirm = async (step) => {
    seen.push({ n: step.submitted?.reports?.length ?? 0 })
    return seen.length === 1 ? { allow: true, picks: { Q1: 'B' } } : { allow: true, picks: { Q1: 'B' } }
  }
  await runEngineTurn(h)
  const a = task.steps.find((s) => s.id === 'a')!
  assert.deepEqual(
    seen.map((x) => x.n),
    [1, 2],
    '改了决策后重出了第 2 版，再确认一次',
  )
  assert.deepEqual(
    a.submitted?.reports?.map((v) => v.result),
    ['changed', 'confirmed'],
  )
  const rerun = log.filter((c) => c.step?.id === 'a')[1]
  assert.match(rerun.prompt, /Q1「路线」：你推荐「订阅 store」，用户改选「手动刷新」/)
  const down = log.find((c) => c.step?.id === 'b')!
  assert.match(down.prompt, /## 用户确认的决策\n- Q1 路线：手动刷新/)
  assert.doesNotMatch(down.prompt, /边做边说的话/)
})

test('阶段报告：没改决策确认后按 next 接着问，新的一版没有新问题就直接往下走，不再让用户确认一次（用户 2026-11-25）', async () => {
  const w = workflow()
  w.flows[0].nodes[0].hooks.confirm = true
  const task = flowRun('r-report-auto')
  const log: AgentCall[] = []
  let round = 0
  const h = host(task, log, async (call) => {
    if (call.step?.id === 'a') {
      round++
      call.orch!.submitReport!({
        summary: round === 1 ? '用方案 A' : '用方案 A（压测过）',
        decisions: [
          {
            id: 'Q1',
            title: '路线',
            question: '',
            options: [
              { id: 'A', label: '订阅 store', note: '' },
              { id: 'B', label: '手动刷新', note: '' },
            ],
            pick: 'A',
            why: '',
            self: false,
          },
        ],
        details: '',
        next: round === 1 ? '再压测一下边界' : '',
      })
    }
    return { ok: true, text: '好了' }
  })
  h.workflow = w
  let asks = 0
  h.confirm = async () => (++asks, { allow: true, picks: { Q1: 'A' } })
  await runEngineTurn(h)
  const a = task.steps.find((s) => s.id === 'a')!
  assert.equal(asks, 1, '只确认了一次')
  assert.deepEqual(
    a.submitted?.reports?.map((v) => v.result),
    ['next', 'auto'],
  )
  const down = log.find((c) => c.step?.id === 'b')!
  assert.match(down.prompt, /用方案 A（压测过）/)
})

test('改代码的运行的收尾：评审不通过意见交回收尾节点修，修完再评审、测试都过了才待合回', async () => {
  const w = withWrapUp(workflow(), { worker: 'w', reviewer: 'rv', tester: 'ts' })
  const task = flowRun('r-wrap', { steps: planTask(w).steps })
  const log: AgentCall[] = []
  let reviews = 0
  const h = host(task, log, async (call) => {
    const s = call.step!
    if (s.slot === 'review') {
      const fail = s.nodeId === 'review' && ++reviews === 1
      call.orch!.submitVerdict!({
        verdict: fail ? 'fail' : 'pass',
        blockers: fail ? [{ what: '漏了空值', fix: '补上' } as never] : [],
      })
      return { ok: true, text: fail ? '漏了空值' : '没问题' }
    }
    return { ok: true, text: `${s.title}好了` }
  })
  h.agents = [agent('w', '执行'), agent('rv', '评审'), agent('ts', '测试')]
  h.workflow = w
  await runEngineTurn(h)
  assert.equal(task.flowRun?.phase, 'ready', JSON.stringify(task.messages.filter((m) => m.error).map((m) => m.text)))
  const order = log.map((c) => (c.step!.slot === 'review' ? c.step!.nodeId : c.step!.id))
  assert.deepEqual(order, ['a', 'b', 'wrapup', 'review', 'wrapup', 'review', 'test'])
  assert.match(log[4].prompt, /漏了空值/, '评审意见交回收尾节点')
})

test('只有父对话能启动工作流：起的是运行（不是子对话），父对话计划里有一步等它', async () => {
  const task = {
    ...newTask({ projectId: 'p', mode: 'chat', agentId: 'm', prompt: '做功能' } as never, undefined, '', 'p9'),
    id: 'p9',
  } as Task
  const started: { workflowId: string; input: string }[] = []
  const h = host(task, [], async (call) => {
    assert.equal(call.orch?.planning, true)
    assert.match(call.prompt, /## 可用工作流\n- id: wf｜执行计划（默认）/)
    assert.match(call.prompt, /拿不准就交给子对话，不起工作流/)
    assert.equal(call.orch!.pickWorkflow('没有这个').ok, false)
    const got = call.orch!.pickWorkflow('执行计划')
    assert.ok(got.ok)
    const r = await call.orch!.runs.startWorkflow(got.flow, '做功能', '做功能')
    assert.equal(r.ok, true)
    return { ok: true, text: '已启动工作流' }
  })
  h.agents = [agent('m', '协调器', { canDelegate: true, canPlan: true })]
  h.listConversations = async () => []
  h.runs = {
    start: async (p) => {
      started.push({ workflowId: p.workflowId, input: p.input })
      return { ok: true, id: 'r9', info: '已起' }
    },
    list: async () => [],
    message: async () => ({ ok: true, info: '' }),
    revise: async () => ({ ok: true, info: '' }),
    answer: async () => ({ ok: true, info: '' }),
    stop: async () => ({ ok: true, info: '' }),
    finish: async () => ({ ok: true, info: '' }),
  }
  await runEngineTurn(h)
  assert.deepEqual(started, [{ workflowId: 'wf', input: '做功能' }])
  assert.equal(
    task.plans.at(-1)?.steps.some((s) => s.waits.some((w) => w.ref === 'r9' && w.kind === 'workflow')),
    true,
    '父计划等它',
  )

  // 没开 canPlan 的父对话、子对话（即使角色开了 canPlan）：不列目录，pickWorkflow 拒绝
  for (const [t0, a] of [
    [{ ...task, id: 'p10', plans: [], messages: [] } as Task, agent('m', '协调器', { canDelegate: true })],
    [
      { ...task, id: 'c10', parentTaskId: 'p9', plans: [], messages: [] } as Task,
      agent('m', '执行', { canPlan: true }),
    ],
  ] as const) {
    const h2 = host(t0, [], async (call) => {
      assert.equal(call.orch?.planning, false)
      assert.doesNotMatch(call.prompt, /## 可用工作流/)
      assert.match(
        call.orch!.pickWorkflow('').ok ? '' : (call.orch!.pickWorkflow('') as { info: string }).info,
        /只有项目里的父对话能启动工作流/,
      )
      assert.equal(
        (await call.orch!.runs.startWorkflow({ workflowId: 'wf', workflowName: '', kind: 'change' }, 'x', 'x')).ok,
        false,
      )
      return { ok: true, text: '直接做' }
    })
    h2.agents = [a]
    await runEngineTurn(h2)
  }
})

test('老版本的工作流任务（没有 flowRun）：不崩，报一句不能继续', async () => {
  const w = workflow()
  const task = {
    ...newTask({ projectId: 'p', mode: 'workflow', prompt: '做功能' } as never, w, '', 'old1', [w]),
    id: 'old1',
  } as Task
  const log: AgentCall[] = []
  const h = host(task, log, async () => ({ ok: true, text: '好' }))
  h.workflow = w
  await runEngineTurn(h)
  assert.equal(task.status, 'failed')
  assert.deepEqual(log, [], '一个节点都不跑')
  assert.ok(task.messages.some((m) => /旧版的工作流任务/.test(m.text)))
})

test('协调 Agent：一条消息只交给一个子对话，同一段话再发给别的子对话被拒绝', async () => {
  const task = {
    ...newTask({ projectId: 'p', mode: 'chat', agentId: 'm', prompt: '定成硬规则' } as never, undefined, '', 'p1'),
    id: 'p1',
  } as Task
  const log: AgentCall[] = []
  const sent: string[] = []
  const h = host(task, log, async (call) => {
    const rule = '【硬规则】截图失败就不下视觉结论'
    assert.equal((await call.orch!.sendToConversation('c1', rule)).ok, true)
    const again = await call.orch!.sendToConversation('c2', rule)
    assert.equal(again.ok, false)
    assert.match(again.info, /一条消息只交给一个子对话/)
    // 给同一个子对话补充、换一段话给别的子对话照常放行
    assert.equal((await call.orch!.sendToConversation('c1', rule)).ok, true)
    assert.equal((await call.orch!.sendToConversation('c2', '改按钮颜色')).ok, true)
    return { ok: true, text: '已交给最相关的子对话。' }
  })
  h.agents = [agent('m', '协调', { canDelegate: true })]
  h.listConversations = async () => []
  h.sendToConversation = async (id) => {
    sent.push(id)
    return { ok: true, info: `已交给「${id}」` }
  }

  await runEngineTurn(h)
  assert.deepEqual(sent, ['c1', 'c1', 'c2'])
})

test('协调 Agent：同一段话只在这条用户消息里去重，用户新发一条后交给别的子对话照常放行（重启后按记录同样判断）', async () => {
  const task = {
    ...newTask({ projectId: 'p', mode: 'chat', agentId: 'm', prompt: '先把 A 做完' } as never, undefined, '', 'u1'),
    id: 'p1',
  } as Task
  const got: { id: string; ok: boolean }[] = []
  let to = 'c1'
  const h = host(task, [], async (call) => {
    const r = await call.orch!.sendToConversation(to, '继续')
    got.push({ id: to, ok: r.ok })
    // 照 CLI 的样子把这次调用记进对话：重启后内存里的记录没了，只能按对话里的记录查
    task.messages.push({
      id: `a${got.length}`,
      role: 'agent',
      agentId: 'm',
      step: '',
      text: '',
      tools: [
        {
          kind: 'other',
          name: 'MCP',
          label: 'panel · send_to_conversation',
          detail: '',
          input: JSON.stringify({ id: to, message: '继续' }),
          ...(!r.ok && { failed: true }),
        },
      ],
      at: '',
    } as never)
    return { ok: true, text: '好' }
  })
  h.agents = [agent('m', '协调', { canDelegate: true })]
  h.listConversations = async () => []
  h.sendToConversation = async (id) => ({ ok: true, info: `已交给「${id}」` })

  await runEngineTurn(h)
  // 子对话交回拉起的一轮：还是同一条用户消息，「继续」再交给 c2 被拒
  task.messages.push({
    id: 's1',
    role: 'system',
    agentId: '',
    step: '',
    text: '子对话 A 做完了',
    tools: [],
    at: '',
    panel: 'child',
  } as never)
  to = 'c2'
  await runEngineTurn(h)
  // 用户新发一条：同一句短话交给 c2 放行
  task.messages.push({ id: 'u2', role: 'user', agentId: '', step: '', text: 'B 也继续', tools: [], at: '' } as never)
  await runEngineTurn(h)
  // 重启：换一个对象（内存里的 handedOff 没了），这条消息里再交给 c3 仍按对话记录拒绝
  const again = structuredClone(task)
  const h2 = { ...h, task: again }
  to = 'c3'
  const r = await (async () => {
    let out: { ok: boolean; info: string } | undefined
    h2.runAgent = async (call) => {
      out = await call.orch!.sendToConversation('c3', '继续')
      return { ok: true, text: '好' }
    }
    await runEngineTurn(h2)
    return out!
  })()
  assert.deepEqual(got, [
    { id: 'c1', ok: true },
    { id: 'c2', ok: false },
    { id: 'c2', ok: true },
  ])
  assert.equal(r.ok, false)
  assert.match(r.info, /已经交给了子对话 c2/)
})

test('协调 Agent：新建子对话并交给它，子对话自己不能再分派', async () => {
  const task = {
    ...newTask({ projectId: 'p', mode: 'chat', agentId: 'm', prompt: '实现登录' } as never, undefined, '', 'p1'),
    id: 'p1',
  } as Task
  const log: AgentCall[] = []
  const made: { title: string; message: string }[] = []
  const h = host(task, log, async (call) => {
    assert.equal(call.orch?.coordinator, true)
    // 父对话只统筹：不改文件、不开分支，收集到模块为止就交出去
    assert.match(call.prompt, /父对话只统筹，不动手/)
    assert.match(call.prompt, /不修改、新建或删除任何文件/)
    assert.match(call.prompt, /分派前只收集到模块为止/)
    assert.doesNotMatch(call.prompt, /可以自己当场改/)
    assert.match(await call.orch!.conversations(), /还没有子对话/)
    const r = await call.orch!.createConversation('登录改造', '实现登录，带手机号验证码')
    assert.equal(r.ok, true)
    return { ok: true, text: '已交给子对话。' }
  })
  h.agents = [agent('m', '协调', { canDelegate: true })]
  h.listConversations = async () => []
  h.createConversation = async ({ title, message }) => {
    made.push({ title, message })
    return { ok: true, id: 'c1', title, info: '已新建' }
  }

  await runEngineTurn(h)
  assert.deepEqual(made, [{ title: '登录改造', message: '实现登录，带手机号验证码' }])
  // 新建子对话不再另记居中的系统提示：工具调用本身显示成「新建子对话 登录改造」
  assert.ok(!task.messages.some((m) => m.role === 'system' && /新建了子对话/.test(m.text)))
  assert.equal(log.length, 1)

  // 子对话里即使 Agent 配了 canDelegate，也不能再创建子对话
  const sub = {
    ...newTask({ projectId: 'p', mode: 'chat', agentId: 'm', prompt: '继续' } as never, undefined, '', 'c1'),
    id: 'c1',
    parentTaskId: 'p1',
    rootTaskId: 'p1',
  } as Task
  const subLog: AgentCall[] = []
  const sh = host(sub, subLog, async (call) => {
    assert.equal(call.orch?.coordinator, false)
    assert.match(await call.orch!.conversations(), /不能分派子对话/)
    return { ok: true, text: '好的' }
  })
  sh.agents = [agent('m', '协调', { canDelegate: true })]
  await runEngineTurn(sh)
  assert.equal(subLog.length, 1)
})

test('协调 Agent：子对话失败后另建「（重试）」会被拒绝，要交回原来那个子对话（用户 2026-10-25）', async () => {
  const task = {
    ...newTask({ projectId: 'p', mode: 'chat', agentId: 'm', prompt: '重试一下' } as never, undefined, '', 'p1'),
    id: 'p1',
  } as Task
  const log: AgentCall[] = []
  const made: string[] = []
  const infos: string[] = []
  const h = host(task, log, async (call) => {
    assert.match(call.prompt, /重试：用 send_to_conversation 交回原来那个子对话/)
    const r = await call.orch!.createConversation('修登录（重试）', '再做一遍')
    infos.push(r.info)
    assert.equal(r.ok, false)
    // 换了一件事照常新建
    assert.equal((await call.orch!.createConversation('改按钮颜色', '改成蓝色')).ok, true)
    return { ok: true, text: '已交回原来的子对话。' }
  })
  h.agents = [agent('m', '协调', { canDelegate: true })]
  h.listConversations = async () => [
    { id: 'c1', title: '修登录', status: convStateText('failed'), summary: '', at: '' },
  ]
  h.createConversation = async ({ title }) => {
    made.push(title)
    return { ok: true, id: 'c2', title, info: '已新建' }
  }
  await runEngineTurn(h)
  assert.deepEqual(made, ['改按钮颜色'])
  assert.match(infos[0], /send_to_conversation 交回给它（id c1）/)
})

/**
 * 对话等子任务时用户照样能聊：消息马上开一轮回复；整批交回时还在回复就插话打断，
 * 插不进去的等这一轮结束再交
 */
async function chatWhileHelpers(steerOk: boolean) {
  const id = steerOk ? 'h1' : 'h2'
  const task = {
    ...newTask({ projectId: 'p', mode: 'chat', agentId: 'm', prompt: '查一下' } as never, undefined, '', id),
    id,
  } as Task
  const log: AgentCall[] = []
  let release!: () => void
  const helperGo = new Promise<void>((r) => (release = r))
  const steered: string[] = []
  let turn = 0
  const h = host(task, log, async (call) => {
    if (call.step) {
      await helperGo
      return { ok: true, text: '查到了' }
    }
    turn++
    if (turn === 1) {
      assert.equal(call.orch!.spawn([{ title: '调研', instructions: '查资料' }]).ids.length, 1)
      return { ok: true, text: '派出去了' }
    }
    if (turn === 2) {
      assert.match(call.prompt, /等待期间发来了消息[\s\S]*进度怎么样/)
      // 回复用户的时候子任务交回了：先插话打断这一轮
      release()
      for (let i = 0; i < 50 && !steered.length; i++) await new Promise((r) => setTimeout(r, 5))
      assert.equal(steered.length, 1)
      assert.match(steered[0], /先放下正在回复的这条用户消息[\s\S]*查到了/)
      return { ok: true, text: '还在查' }
    }
    assert.match(call.prompt, /子任务都结束了，结果如下[\s\S]*查到了/)
    return { ok: true, text: '整理好了' }
  })
  h.agents = [agent('m', '协调')]
  let asked = 0
  h.waitChat = (signal) => {
    if (asked++ === 0) {
      task.messages.push({ id: 'u2', role: 'user', agentId: '', step: '', text: '进度怎么样', tools: [], at: '' })
      return Promise.resolve('进度怎么样')
    }
    return new Promise((r) => signal.addEventListener('abort', () => r(null), { once: true }))
  }
  h.steer = async (stepId, text) => {
    assert.equal(stepId, '')
    steered.push(text)
    return steerOk
  }
  await runEngineTurn(h)
  assert.equal(task.status, 'done')
  assert.ok(task.messages.some((m) => m.role === 'user' && m.text === '进度怎么样' && !m.step))
  assert.equal(task.messages.filter((m) => m.panel === 'helpers').length, 1, '结果只交回一次')
  return log.filter((c) => !c.step).length
}

test('等子任务时发消息：马上回复，结果交回时插话打断', async () => {
  assert.equal(await chatWhileHelpers(true), 2, '结果插进了回复用户的那一轮，不再单独开一轮')
})

test('等子任务时发消息：插话交不进去，回复完再处理结果', async () => {
  assert.equal(await chatWhileHelpers(false), 3)
})

test('分派角色用在不能分派的地方：明说角色设定里的分派规则这次不适用', async () => {
  const mk = (id: string, extra: Partial<Parameters<typeof newTask>[0]> = {}) =>
    ({
      ...newTask(
        { projectId: 'p', mode: 'chat', agentId: 'm', prompt: '查一下', ...extra } as never,
        undefined,
        '',
        id,
      ),
      id,
    }) as Task
  const run = async (task: Task) => {
    const log: AgentCall[] = []
    const h = host(task, log, async () => ({ ok: true, text: '好了' }))
    h.agents = [agent('m', '统筹', { canDelegate: true })]
    await runEngineTurn(h)
    return log[0]
  }
  // 子对话里换成了「统筹」：不能再建子对话
  const sub = await run(mk('s1', { parentTaskId: 'top' }))
  assert.equal(sub.orch?.coordinator, false)
  assert.match(sub.prompt, /不能创建子对话/)
  assert.match(sub.prompt, /分派子对话的规则这次不适用/)
  // Chat 模式（没有项目）：不按分派对话提示，提示词另起一套（ADR 0038），根本不提子对话的工具
  const free = await run(mk('s2', { projectId: '' }))
  assert.equal(free.orch?.coordinator, false)
  assert.match(free.prompt, /## Chat 模式/)
  assert.doesNotMatch(free.prompt, /create_conversation|## 执行方式/)
  // 项目里的父对话：能分派，不加这句
  const top = await run(mk('s3'))
  assert.equal(top.orch?.coordinator, true)
  assert.doesNotMatch(top.prompt, /这次不适用/)
})

test('回复完停在等下一句时被停下：这一轮算正常结束，不记成被打断', async () => {
  const mk = (id: string) =>
    ({
      ...newTask({ projectId: 'p', mode: 'chat', agentId: 'm', prompt: '查一下' } as never, undefined, '', id),
      id,
    }) as Task
  // CLI 已经报过这一轮完成（turnDoneAt），之后保活的进程被收掉
  const idle = mk('k1')
  await runEngineTurn(
    host(idle, [], async () => {
      idle.turnDoneAt = new Date(Date.now() + 5).toISOString()
      return { ok: false, stopped: true, error: '已停止' }
    }),
  )
  assert.equal(idle.turns.at(-1)?.status, 'done')
  // 回复到一半被停：照样是被打断
  const half = mk('k2')
  await runEngineTurn(host(half, [], async () => ({ ok: false, stopped: true, error: '已停止' })))
  assert.equal(half.turns.at(-1)?.status, 'stopped')
})

test('list_conversations：父对话能看到子对话在做什么、在等什么、多久没新输出', async () => {
  const task = {
    ...newTask({ projectId: 'p', mode: 'chat', agentId: 'm', prompt: '看下子对话' } as never, undefined, '', 'p4'),
    id: 'p4',
  } as Task
  const log: AgentCall[] = []
  const h = host(task, log, async (call) => {
    const text = await call.orch!.conversations()
    assert.match(text, /改后端/)
    assert.match(text, /等 1 个后台命令/)
    assert.match(text, /在做：跑测试/)
    assert.match(text, /最后活动/)
    // 每轮的「现有子对话」段不带逐分钟变的时间（会让整段每轮重发）：要看多久没输出用上面的 list_conversations
    const section = call.prompt.split('## 现有子对话')[1]?.split('\n## ')[0] ?? ''
    assert.match(section, /c2｜改前端/)
    assert.doesNotMatch(section, /最后活动|分钟前|没有新输出/)
    return { ok: true, text: '好' }
  })
  h.agents = [agent('m', '协调', { canDelegate: true })]
  h.listConversations = async () => [
    {
      id: 'c1',
      title: '改后端',
      status: 'running',
      busy: true,
      summary: '在改接口',
      at: '2026-01-01T10:00:00Z',
      doing: '跑测试',
      waiting: '等 1 个后台命令',
      lastActivityAt: new Date().toISOString(),
    },
    {
      id: 'c2',
      title: '改前端',
      status: 'running',
      state: 'running',
      busy: true,
      summary: '在改页面',
      at: '2026-01-01T10:00:00Z',
      lastActivityAt: new Date(Date.now() - 15 * 60_000).toISOString(),
    },
  ]

  await runEngineTurn(h)
  assert.equal(log.length, 1)
})

/**
 * 回归（用户 2026-10-25 报）：计划已经结束（finish_plan）之后又派子对话，
 * 子对话挂不上任何步骤，计划面板停在上次「已完成」——用户看不到这些子对话属于哪一步。
 * 现在派子对话一定要挂上一步：计划结束了就重开它、补一步，标题用子对话的标题。
 */
test('协调 Agent：计划已结束后派子对话，自动重开计划并补一步（不再是挂不上）', async () => {
  const task = {
    ...newTask({ projectId: 'p', mode: 'chat', agentId: 'm', prompt: '继续派活' } as never, undefined, '', 'p1'),
    id: 'p1',
  } as Task
  const log: AgentCall[] = []
  const h = host(task, log, async (call) => {
    // 先列一份计划再提前结束它：模拟上一轮的「计划已完成」
    assert.equal(
      (
        await call.orch!.setPlan({
          steps: [{ title: '改界面', status: 'done' }, { title: '收尾的活' }],
        })
      ).ok,
      true,
    )
    assert.equal((await call.orch!.finishPlan('改好了界面，收尾的活交给子对话')).ok, true)
    assert.equal(activePlanOf(task), undefined, '计划确实结束了')
    // 总结记在这个对话自己的计划上（ADR 0041：各写各的计划）
    assert.equal(task.plans.at(-1)!.summary, '改好了界面，收尾的活交给子对话')
    const r = await call.orch!.createConversation('设计页 AI 对话复用 Chat 样式', '把设计页的对话换成 Chat 样式')
    assert.equal(r.ok, true)
    assert.match(r.info, /等待中/, '子对话挂到了步骤上')
    return { ok: true, text: '已交给子对话。' }
  })
  h.agents = [agent('m', '协调', { canDelegate: true })]
  h.listConversations = async () => []
  h.createConversation = async ({ title }) => ({ ok: true, id: 'c1', title, info: '已新建' })

  await runEngineTurn(h)
  const plan = task.plans.at(-1)!
  assert.equal(plan.doneAt, '', '计划被重新打开')
  const step = plan.steps.find((s) => s.auto)
  assert.ok(step, '自动补了一步')
  assert.equal(step!.title, '子对话：设计页 AI 对话复用 Chat 样式', '用子对话的标题')
  assert.equal(step!.status, 'waiting')
  assert.equal(step!.waits[0]?.ref, 'c1')
})

/** 真实接口测试发现：最后一步标完成时计划自动收起，模型没带 summary，计划上就一直没有总结 */
test('计划自动收起没带总结：set_plan 提醒补，finish_plan 只把总结补到刚收起的那份上', async () => {
  const task = {
    ...newTask({ projectId: 'p', mode: 'chat', agentId: 'm', prompt: '写两个文件' } as never, undefined, '', 'p2'),
    id: 'p2',
  } as Task
  const h = host(task, [], async (call) => {
    await call.orch!.setPlan({ steps: [{ title: '写 a' }, { title: '写 b' }] })
    const r = await call.orch!.setPlan({
      steps: [
        { title: '写 a', status: 'done' },
        { title: '写 b', status: 'done' },
      ],
    })
    assert.equal(activePlanOf(task), undefined, '全部完成，计划收起')
    assert.match(r.info, /还没写总结：用 finish_plan/)
    const f = await call.orch!.finishPlan('a、b 都写好了')
    assert.equal(f.ok, true)
    assert.equal(task.plans.at(-1)!.summary, 'a、b 都写好了')
    return { ok: true, text: '写好了。' }
  })
  h.agents = [agent('m', '协调')]
  await runEngineTurn(h)
})

/** 拿当前进行中的计划（测试里只关心有没有、内容是什么） */
const activePlanOf = (task: Task) => {
  const last = task.plans.at(-1)
  return last && !last.doneAt ? last : undefined
}

/**
 * ADR 0020：后台命令没点名步骤时自动挂到当前进行中的那一步。
 * 以前不带 step 的长命令在计划里完全看不见，计划就停在上一步（用户报的「做到第 4 步显示第 1 步」）。
 */
test('后台命令没点名步骤：自动挂到当前进行中的那一步，计划跟着变成等待中', async () => {
  const task = {
    ...newTask({ projectId: 'p', mode: 'chat', agentId: 'm', prompt: '修角标' } as never, undefined, '', 't-plan-bg'),
    id: 't-plan-bg',
  } as Task
  applyPlan(task, {
    steps: [{ title: '定位', status: 'done' }, { title: '跑端到端测试', status: 'running' }, { title: '收尾' }],
  })
  const seen: { step?: string }[] = []
  const log: AgentCall[] = []
  let turn = 0
  const h: EngineHost = {
    ...host(task, log, async (call) => {
      if (turn++ === 0) {
        const r = await call.orch!.runBackground({
          command: 'npm run test:e2e',
          name: '端到端测试',
          cwd: '.',
          exclusive: false,
        })
        assert.equal(r.ok, true)
        return { ok: true, text: '已放到后台' }
      }
      return { ok: true, text: '等结果' }
    }),
    runBackground: async (input) => {
      seen.push({ step: input.step })
      return { ok: true, id: 'job-1', info: '已放到后台（编号 job-1）。' }
    },
  }
  h.agents = [agent('m', '协调')]

  await runEngineTurn(h)
  assert.equal(seen.length, 1)
  assert.equal(seen[0].step, '2', '挂到进行中的那一步，而不是不带归属')
  const plan = activePlan(task)!
  assert.equal(plan.steps[1].status, 'waiting', '跑长命令的那一步是等待中，不是进行中')
  assert.equal(plan.steps[1].waits[0]?.ref, 'job-1')
  assert.equal(plan.steps[1].waits[0]?.label, '端到端测试')
})

/** ADR 0020：每轮提示里要正面写出当前进度、滞后提醒，以及「新输入先判计划」「增量还是重开」两条硬约束 */
test('每轮提示：写出当前第几步、计划滞后提醒和新输入先判计划，规则里钉住增量/重开', async () => {
  const sixAgo = new Date(Date.now() - 6 * 60_000).toISOString()
  const task = {
    ...newTask(
      { projectId: 'p', mode: 'chat', agentId: 'm', prompt: '修角标' } as never,
      undefined,
      '',
      't-plan-prompt',
    ),
    id: 't-plan-prompt',
  } as Task
  applyPlan(
    task,
    { steps: [{ title: '定位', status: 'done' }, { title: '接线', status: 'running' }, { title: '跑测试' }] },
    sixAgo,
  )
  const plan = activePlan(task)!
  // 上一次改计划在 7 分钟前，6 分钟前进来过新要求：之后计划没动过
  plan.updatedAt = new Date(Date.now() - 7 * 60_000).toISOString()
  plan.lastInputAt = sixAgo

  const log: AgentCall[] = []
  let turn = 0
  const h = host(task, log, async (call) => {
    if (turn++ === 0) {
      // 每轮都要看到自己现在在第几步
      assert.match(call.prompt, /现在：第 2 步「接线」进行中（已 6 分钟）/)
      assert.match(call.prompt, /下一步是「跑测试」/)
      // running 步骤 6 分钟没变化：提醒先收口
      assert.match(call.prompt, /⚠ 计划还停在「接线」/)
      // 上一次输入之后计划没动过：要求先判计划
      assert.match(call.prompt, /进来了新要求/)
      // 两条硬约束的原句（改措辞要连着这里一起改）
      assert.match(call.prompt, /新输入先判计划/)
      assert.match(call.prompt, /增量还是重开/)
      assert.match(call.prompt, /一份计划里同时只能有一个进行中/)
      assert.match(call.prompt, /什么算完成一步/)
    }
    return { ok: true, text: '好的' }
  })
  h.agents = [agent('m', '协调')]

  await runEngineTurn(h)
  assert.equal(log.length, 1)
})

test('父对话派来的 Bug（ADR 0045）：子对话有 submit_diagnosis，交了报告等用户确认时算执行中；普通子对话、父对话都没有', async () => {
  const kid = (bug: boolean) =>
    ({
      ...newTask({ projectId: 'p', mode: 'chat', agentId: 'w', prompt: '修登录' } as never, undefined, '', 'b1'),
      id: 'b1',
      parentTaskId: 'p0',
      rootTaskId: 'p0',
      ...(bug && { bug: { kind: 'report' } }),
    }) as Task
  const bugKid = kid(true)
  const h = host(bugKid, [], async (call) => {
    assert.ok(call.orch?.diagnose, 'Bug 子对话有交诊断报告的工具')
    assert.ok(call.orch?.bugCase, '也有随查随记的档案工具（ADR 0046）')
    const r = call.orch!.diagnose!({
      level: 'quick',
      attribution: { category: 'recent', change: 'a1b2', how: 'blame' },
      rating: { tier: 'low', percent: 90 },
      symptom: '超时后一直转圈',
      repro: '',
      location: 'login.ts:40',
      stack: [
        { id: 'S1', file: 'login.ts', line: 40, fn: 'retry' },
        { id: 'S2', parent: 'S1', role: 'fault', file: 'login.ts', line: 44, fn: 'retries < max' },
      ],
      evidence: '日志 ← login.ts:44',
      rootCause: '单位不对',
      gist: '重试间隔算错了单位，等的时间越来越长',
      confirmed: true,
      excluded: '',
      fix: '换成次数上限',
      files: ['login.ts'],
      risk: '',
      verify: 'login.test.ts 改前失败改后通过',
      answers: [],
    })
    assert.equal(r.ok, true)
    return { ok: true, text: '已交诊断报告，等确认' }
  })
  h.agents = [agent('w', '执行')]
  await runEngineTurn(h)
  assert.equal(bugKid.requests.length, 0, '不挂成等你处理的请求')
  assert.equal(bugKid.bug?.diagnoses?.[0].status, 'pending')
  assert.equal(
    convState(taskFacts(bugKid)),
    'running',
    '等确认期间子对话算执行中，父对话那边照样转圈（用户 2026-11-03 定的）',
  )

  for (const t0 of [kid(false), { ...kid(false), id: 'p1', parentTaskId: '' } as Task]) {
    const h2 = host(t0, [], async (call) => {
      assert.equal(call.orch?.diagnose, undefined)
      assert.equal(call.orch?.bugCase, undefined)
      return { ok: true, text: '直接修' }
    })
    h2.agents = [agent('w', '执行')]
    await runEngineTurn(h2)
  }
})
