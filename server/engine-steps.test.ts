import assert from 'node:assert/strict'
import { autoSubmit } from './submit-test-kit.ts'
import test from 'node:test'
import { FlowRun } from '../shared/tasks/flow-schema.ts'
import { AgentInput, Workflow, type Agent, type StopReason, type Task } from '../shared/schema.ts'
import { newTask, stopReasonText } from '../shared/task.ts'
import { activePlan, applyPlan, bindWait } from '../shared/plan/index.ts'
import { runEngineTurn } from '../shared/engine/index.ts'
import { retryBase } from '../shared/children/lookup.ts'
import { stopHelper } from '../shared/run/stops.ts'
import type { AgentCall, EngineHost, Orchestra } from '../shared/engine/host.ts'
import { t } from '../shared/i18n.ts'
import { BUILTIN_AGENTS } from '../shared/builtin/agents.ts'
import { composeRole } from '../shared/agents/role.ts'
import { builtinAgentSet } from '../shared/prompt/budget.ts'

/**
 * 多步骤节点：每一步一条 slot=step 的执行记录、一个独立会话，按顺序执行，
 * 上一步的输出作为下一步的输入；失败即停，中断后已完成的步骤不重跑。
 */
const agent = (id: string, name: string): Agent => ({
  ...AgentInput.parse({ name }),
  id,
  createdAt: '',
  updatedAt: '',
})
const agents = [agent('m', '主管'), agent('w', '开发'), agent('v', '验收')]

type StepSpec = {
  id: string
  title: string
  agentId?: string
  instructions?: string
  confirm?: boolean
  review?: { kind: 'sub'; id: string } | null
  maxRounds?: number
}

const workflow = (steps: StepSpec[], withCheck = false): Workflow =>
  Workflow.parse({
    id: 'wf',
    createdAt: '',
    updatedAt: '',
    name: '多步',
    mainAgentId: 'm',
    dispatch: false,
    flows: [
      {
        id: 'main',
        name: '主流程',
        nodes: [
          {
            id: 'a',
            title: '方案与实现',
            instructions: '',
            steps: steps.map((s) => ({ agentId: 'w', ...s })),
          },
        ],
        edges: [
          { id: 'e1', from: 'start', to: 'a' },
          { id: 'e2', from: 'a', to: 'end' },
        ],
      },
      ...(withCheck
        ? [
            {
              id: 'check',
              name: '验收',
              nodes: [{ id: 'verify', title: '验收', agentId: 'v', instructions: '检查。' }],
              edges: [
                { id: 'c1', from: 'start', to: 'verify' },
                { id: 'c2', from: 'verify', to: 'end' },
              ],
            },
          ]
        : []),
    ],
  })

type Failed = { ok: false; stopped?: boolean; error: string }

function makeHost(
  w: Workflow,
  reply: (call: AgentCall) => string | Promise<string | Failed> | Failed,
  confirm?: EngineHost['confirm'],
) {
  const task = {
    ...newTask({ projectId: 'p', mode: 'workflow', prompt: '做功能' } as never, w, '', 't'),
    flowRun: FlowRun.parse({ owner: 'p' }),
    id: 't',
  } as Task
  const log: AgentCall[] = []
  let n = 0
  const host: EngineHost = {
    task,
    agents,
    workflows: [w],
    workflow: w,
    prompt: '做功能',
    changed: () => {},
    newId: () => `id${++n}`,
    confirm,
    runAgent: async (call) => {
      autoSubmit(call)
      log.push(call)
      const r = await reply(call)
      return typeof r === 'string' ? { ok: true, text: r } : r
    },
  }
  return { task, log, host }
}

test('多步骤节点：按顺序执行，每步独立会话，上一步输出交给下一步', async () => {
  const w = workflow([
    { id: 's1', title: '方案', instructions: '先出方案。' },
    { id: 's2', title: '实现', instructions: '按方案实现。' },
  ])
  const { task, log, host } = makeHost(w, (call) => (call.step?.id === 'a/step/s1' ? '第一步的结果' : '第二步的结果'))
  await runEngineTurn(host)

  const node = task.steps.find((s) => s.id === 'a')!
  const s1 = task.steps.find((s) => s.id === 'a/step/s1')!
  const s2 = task.steps.find((s) => s.id === 'a/step/s2')!
  assert.equal(node.status, 'done')
  assert.equal(node.output, '第二步的结果')
  assert.equal(s1.slot, 'step')
  assert.equal(s2.slot, 'step')
  assert.equal(s1.status, 'done')
  assert.equal(s2.status, 'done')
  // 两步各自一个会话，按顺序调用
  assert.deepEqual(
    log.map((c) => c.sessionKey),
    ['a/step/s1', 'a/step/s2'],
  )
  assert.match(log[1].prompt, /第一步的结果/)
  assert.doesNotMatch(log[0].prompt, /第二步/)
})

test('多步骤节点：某一步失败后后面的步骤不执行，节点失败', async () => {
  const w = workflow([
    { id: 's1', title: '一步', instructions: '一。' },
    { id: 's2', title: '二步', instructions: '二。' },
    { id: 's3', title: '三步', instructions: '三。' },
  ])
  const { task, log, host } = makeHost(w, (call) =>
    call.step?.id === 'a/step/s2' ? { ok: false, error: '坏了' } : '完成',
  )
  await runEngineTurn(host)

  assert.equal(task.status, 'failed')
  const node = task.steps.find((s) => s.id === 'a')!
  assert.equal(node.status, 'failed')
  assert.equal(task.steps.find((s) => s.id === 'a/step/s1')!.status, 'done')
  assert.equal(task.steps.find((s) => s.id === 'a/step/s2')!.status, 'failed')
  assert.equal(
    task.steps.find((s) => s.id === 'a/step/s3'),
    undefined,
  )
  assert.equal(log.filter((c) => c.sessionKey === 'a/step/s3').length, 0)
})

test('多步骤节点：确认只作用于配了确认的那一步', async () => {
  const w = workflow([
    { id: 's1', title: '方案', instructions: '一。', confirm: true },
    { id: 's2', title: '实现', instructions: '二。' },
  ])
  const asked: string[] = []
  const { task, host } = makeHost(
    w,
    () => '完成',
    async (step) => {
      asked.push(step.id)
      return { allow: true }
    },
  )
  await runEngineTurn(host)

  assert.deepEqual(asked, ['a/step/s1'])
  assert.equal(task.steps.find((s) => s.id === 'a')!.status, 'done')
})

test('验收没交 submit_verdict：补问一次，还不交就按出错停下，不再默认通过（ADR 0041 第 16 节）', async () => {
  const w = workflow(
    [{ id: 's1', title: '实现', instructions: '写代码。', review: { kind: 'sub', id: 'check' }, maxRounds: 2 }],
    true,
  )
  // 验收节点只在回复里写「通过」，从不调工具：面板不看文字
  const { task, log, host } = makeHost(w, (call) => (call.step?.nodeId === 'verify' ? '验收结论：通过' : '实现结果'))
  await runEngineTurn(host)
  const asks = log.filter((c) => c.step?.nodeId === 'verify' && c.prompt.includes('你还没有用 submit_verdict'))
  assert.equal(asks.length, 1, '在验收节点自己的会话里补问一次')
  const s1 = task.steps.find((s) => s.id === 'a/step/s1')!
  assert.notEqual(s1.verdict, 'pass', '没交结论不算通过')
  assert.equal(task.steps.find((s) => s.id === 'a')!.status, 'failed')
  assert.ok(
    task.messages.some((m) => /没有用 submit_verdict 交结论，不能算通过/.test(m.text)),
    '原因写进对话',
  )
})

test('多步骤节点：验收意见只回到那一步，通过后继续下一步', async () => {
  const w = workflow(
    [
      {
        id: 's1',
        title: '实现',
        instructions: '写代码。',
        review: { kind: 'sub', id: 'check' },
        maxRounds: 2,
      },
      { id: 's2', title: '收尾', instructions: '收尾。' },
    ],
    true,
  )
  let reviews = 0
  const { task, log, host } = makeHost(w, (call) => {
    // 结论只认 submit_verdict（ADR 0041 第 16 节）：第一轮不通过，复看通过
    if (call.step?.nodeId === 'verify') {
      const pass = ++reviews > 1
      call.orch?.submitVerdict?.({ verdict: pass ? 'pass' : 'fail' })
      return pass ? '复看没有问题' : '有一处要改'
    }
    return call.step?.id === 'a/step/s1' ? '实现结果' : '收尾结果'
  })
  await runEngineTurn(host)

  const s1 = task.steps.find((s) => s.id === 'a/step/s1')!
  assert.equal(s1.rounds, 2)
  assert.equal(s1.verdict, 'pass')
  assert.equal(task.steps.find((s) => s.id === 'a/step/s2')!.status, 'done')
  // 返工续接这一步自己的会话
  const rework = log.find((c) => c.sessionKey === 'a/step/s1' && c.prompt.includes('验收没有通过'))
  assert.ok(rework)
  assert.equal(log.filter((c) => c.sessionKey?.startsWith('a/step/s1/review.')).length, 2)
})

test('多步骤节点：停止后续跑不重跑已完成的步骤，只续接没做完的一步', async () => {
  const w = workflow([
    { id: 's1', title: '一步', instructions: '一。' },
    { id: 's2', title: '二步', instructions: '二。' },
  ])
  let stopped = false
  const { task, log, host } = makeHost(w, (call) => {
    if (call.sessionKey === 'a/step/s2' && !stopped) {
      stopped = true
      task.sessions[call.sessionKey] = 'sess2'
      return { ok: false, stopped: true, error: '停止' }
    }
    return call.sessionKey === 'a/step/s1' ? '一步结果' : '二步结果'
  })
  await runEngineTurn(host)
  assert.equal(task.status, 'stopped')
  assert.equal(task.steps.find((s) => s.id === 'a/step/s1')!.status, 'done')
  assert.equal(task.steps.find((s) => s.id === 'a/step/s2')!.status, 'pending')

  // 每一轮在服务端都是一个新宿主；这里沿用同一个，复位上一轮失败时的暂停标记
  host.halted = false
  await runEngineTurn(host)
  assert.equal(task.status, 'done')
  assert.equal(task.steps.find((s) => s.id === 'a')!.status, 'done')
  // 第一步只跑过一次
  assert.equal(log.filter((c) => c.sessionKey === 'a/step/s1').length, 1)
  const resumed = log.filter((c) => c.sessionKey === 'a/step/s2')
  assert.equal(resumed.length, 2)
  assert.match(resumed[1].prompt, /被中断/)
})

test('多步骤节点：步骤派出的子 Agent 挂在步骤记录下，一次派多个全部同时开跑、不排队', async () => {
  const w = workflow([{ id: 's1', title: '一步', instructions: '一。' }])
  // 以前整个任务同时最多跑 6 个、多的排队（用户 2026-10-29 要求去掉）：派 8 个，每个都等到 8 个全开跑才结束，
  // 还有排队的话凑不齐，3 秒后放行并判失败
  const N = 8
  let started = 0
  let timedOut = false
  let release!: () => void
  const all = new Promise<void>((r) => (release = r))
  const timer = setTimeout(() => {
    timedOut = true
    release()
  }, 3000)
  const { task, host } = makeHost(w, async (call) => {
    if (call.step?.id === 'a/step/s1') {
      const ids = call.orch!.spawn(
        Array.from({ length: N }, (_, i) => ({ title: `子任务 ${i + 1}`, instructions: '帮我查一下' })),
      ).ids
      assert.equal(ids.length, N)
      await call.orch!.wait(ids, 5000)
      return '一步结果'
    }
    if (++started === N) release()
    await all
    return '子任务结果'
  })
  await runEngineTurn(host)
  clearTimeout(timer)
  assert.ok(!timedOut, `${N} 个子任务应同时开跑，不该排队等前面的做完`)
  const helpers = task.steps.filter((s) => s.slot === 'sub')
  assert.equal(helpers.length, N)
  for (const helper of helpers) {
    assert.equal(helper.parentId, 'a/step/s1')
    assert.equal(helper.status, 'done')
  }
  // wait 已经取回的结果不再重复并进节点输出
  assert.equal(task.steps.find((s) => s.id === 'a/step/s1')!.output, '一步结果')
})

test('终止或抛异常的子任务只收它自己：终止的按「已终止」、抛异常的按失败交回，别的子任务和节点照常做完', async () => {
  const w = workflow([{ id: 's1', title: '一步', instructions: '一。' }])
  let report = ''
  const { task, host } = makeHost(w, async (call) => {
    if (call.step?.id === 'a/step/s1') {
      const ids = call.orch!.spawn([
        { title: '慢的', instructions: '一直查' },
        { title: '快的', instructions: '查一下' },
        // 启动 CLI 前抛异常的：以前停在执行中、终止又说已经结束了，等它的节点也跟着抛错
        { title: '坏的', instructions: '查一下' },
      ]).ids
      // 子任务都开始以后再终止「慢的」（界面上的按钮走的就是 stopHelper）
      await new Promise((r) => setTimeout(r, 10))
      const r = call.orch!.stopHelpers([ids[0]], '方向错了')
      assert.equal(r.ok, true)
      assert.match(r.info, /已终止 1 个子任务/)
      assert.equal(stopHelper('t', ids[0], '再停一次'), false, '已经停了的不能再停')
      const got = await call.orch!.wait(ids, 1000)
      report = JSON.stringify(got.done)
      return '一步结果'
    }
    if (call.step?.title === '慢的') {
      // 模拟一直在跑的 CLI：直到这一次调用自己的信号被触发
      await new Promise<void>((r) => call.signal?.addEventListener('abort', () => r(), { once: true }))
      return { ok: false as const, stopped: true, error: '已停止' }
    }
    if (call.step?.title === '坏的') throw new Error('配置文件被占用')
    return '快的结果'
  })
  await runEngineTurn(host)
  const slow = task.steps.find((s) => s.title === '慢的')!
  const fast = task.steps.find((s) => s.title === '快的')!
  const bad = task.steps.find((s) => s.title === '坏的')!
  assert.equal(slow.status, 'skipped')
  assert.equal(fast.status, 'done')
  assert.equal(bad.status, 'failed')
  assert.ok(bad.endedAt)
  assert.equal(task.steps.find((s) => s.id === 'a')!.status, 'done')
  assert.match(report, /已终止：方向错了/)
  assert.match(report, /配置文件被占用/, '失败原因交回给派它的节点')
  assert.ok(
    task.messages.some((m) => m.step === bad.id && m.error && m.text.includes('配置文件被占用')),
    '报错显示在子任务里',
  )
})

test('只对子对话有用的规则只给子对话：协调器、全能和单独对话的角色和提示词里都没有', async () => {
  const builtin = builtinAgentSet()
  const seen = async (key: string, sub: boolean) => {
    const agent = builtin.find((a) => a.id === `builtin:${key}`)!
    let prompt = ''
    await runEngineTurn({
      task: {
        ...newTask(
          { projectId: 'p', mode: 'chat', agentId: agent.id, askUser: true, prompt: '改一下' } as never,
          undefined,
          '',
          't',
        ),
        id: 't',
        ...(sub ? { parentTaskId: 'parent', rootTaskId: 'parent' } : {}),
      } as Task,
      agents: builtin,
      workflows: [],
      prompt: '改一下',
      policy: { push: 'ask', tools: [] },
      messageParent: sub ? async () => ({ ok: true, info: '' }) : undefined,
      changed: () => {},
      newId: () => 'x',
      runAgent: async (call) => {
        prompt ||= call.fresh ?? call.prompt
        return { ok: true, text: '好了' }
      },
    })
    return `${composeRole(agent, builtin)}\n${prompt}`
  }
  const only = [/停下.*先提问/, /收尾建议(?:要|也)交给用户选/, /suggest_next_step/]
  for (const key of ['orchestrator', 'solo', 'worker', 'developer'])
    for (const re of only.slice(0, 2)) assert.doesNotMatch(await seen(key, false), re, `顶层的 ${key} 不带`)
  for (const key of ['worker', 'implementer'])
    for (const re of only) assert.match(await seen(key, true), re, `子对话 ${key} 照样拿得到`)
})

test('推送由父对话决定：子对话的提示词不问用户要不要推送，父对话侧仍按授权流程问一次', async () => {
  /** 每次调用拿到的推送授权工具（ask_push）：只有项目推送策略为「问一次」的顶层对话本身有 */
  let pushTool: Orchestra['askPush']
  // 经函数读：assert.equal 会把变量收窄成 undefined，之后 runAgent 里的赋值 TS 看不见
  const pushOf = () => pushTool
  /** 跑一轮对话，拿回这次交给 CLI 的提示词 */
  const promptsOf = async (
    chat: Record<string, unknown>,
    extra: Partial<EngineHost> = {},
    /** 任务上 newTask 给不出的字段（worktree 这类运行时状态） */
    patch: Record<string, unknown> = {},
  ) => {
    const prompts: string[] = []
    const task = {
      ...newTask({ projectId: 'p', mode: 'chat', prompt: '把剩下的测试补完', ...chat } as never, undefined, '', 'kid'),
      id: 'kid',
      ...patch,
    } as Task
    await runEngineTurn({
      task,
      agents,
      workflows: [],
      prompt: '把剩下的测试补完',
      // 项目设置是「第一次问」：这正是子对话以前会弹「要不要推送」的地方
      policy: { push: 'ask', tools: [] },
      // 有 messageParent 才有「收尾建议要交给用户选」那一段
      messageParent: async () => ({ ok: true, info: '' }),
      changed: () => {},
      newId: () => 'x',
      runAgent: async (call) => {
        autoSubmit(call)
        prompts.push(call.prompt)
        pushTool = call.orch?.askPush
        return { ok: true, text: '好了' }
      },
      askPush: async () => ({ allow: true }),
      ...extra,
    })
    return prompts
  }

  const child = await promptsOf({ parentTaskId: 'parent', askUser: true }, { wrapUp: 'merge' })
  assert.equal(child.length, 1)
  assert.match(child[0], /由父对话决定，不在你的处理范围内/)
  assert.match(child[0], /不执行、不询问用户、也不写进提问、计划步骤或建议/)
  assert.match(child[0], /完成」就是改动已合回父对话所在的分支/, '完成只到「已合回父对话所在的分支」')
  assert.match(child[0], /面板会自动列成计划的最后一步，不要自己再写一步/, '合回父分支由面板列成计划的最后一步')
  assert.match(child[0], /## 收尾：计划的最后一步[\s\S]*submit_merge/)
  // P4 工作区：收尾是按文件类型分 changelist，不是合回分支
  const p4 = await promptsOf({ parentTaskId: 'parent' }, { wrapUp: 'p4' })
  assert.match(p4[0], /完成」就是改动已按文件类型分进各自的 pending changelist/)
  assert.match(p4[0], /\[C\+\+\][\s\S]*\[XLSX\][\s\S]*\[Lua\][\s\S]*\[Other\]/)
  assert.match(p4[0], /不能全留在 default，也不能把几类放进同一个/)
  // 有面板的分 changelist 工具时交给它分；父对话自己放 CL 也要守同一套规则（曾经建出「[C++/Lua] …」）
  const p4Tool = await promptsOf(
    { parentTaskId: 'parent' },
    { wrapUp: 'p4', p4Split: async () => ({ ok: true, info: '' }) },
  )
  assert.match(p4Tool[0], /调用 p4_split_changelists 分/)
  const p4Main = await promptsOf({}, { p4Split: async () => ({ ok: true, info: '' }) })
  assert.match(p4Main[0], /## P4 changelist[\s\S]*调用 p4_split_changelists 分/)
  assert.match(p4Main[0], /不对整个工作区跑/, '大项目里不做整个工作区的 p4 扫描')
  assert.doesNotMatch(p4[0], /## P4 changelist/, '子对话的收尾已经写了，不重复一段')
  // 共用父对话目录的 Git 子对话没有收尾这一步
  const shared = await promptsOf({ parentTaskId: 'parent' })
  assert.doesNotMatch(shared[0], /## 收尾：计划的最后一步/)
  assert.match(child[0], /不要写「等推送 \/ 等合入其他分支 \/ 同步远端」/, '计划步骤里也不许写等推送')
  assert.doesNotMatch(child[0], /ask_push/, '子对话不再问用户要不要推送')
  assert.equal(pushOf(), undefined, '子对话拿不到 ask_push')
  // 收尾建议的工具说明也写清了：只能写本地动作、remote 必须写 none
  assert.match(child[0], /remote 必须写/)
  assert.match(child[0], /问题会交给父对话（父对话开着「提问」时再转给用户）/)
  // 子对话没开「提问」：问题和收尾建议都自己决定，不要求提问、也不要求 suggest_next_step
  const solo = await promptsOf({ parentTaskId: 'parent', askUser: false }, { wrapUp: 'merge' })
  assert.match(solo[0], /## 「提问」关着：自己决定/)
  assert.doesNotMatch(solo[0], /## 停下之前先提问|## 收尾建议要交给用户选/)
  assert.match(solo[0], /## 子对话的完成标准/)

  const main = await promptsOf({})
  assert.equal(main.length, 1)
  assert.match(
    main[0],
    /第一次需要推送时问一次」。任务做完、验证通过并在本地提交之后，调用面板工具 ask_push 请用户授权推送并合并主干/,
    '父对话的授权规则：问一次时把合并主干也算进这次授权，用面板的授权卡问（回答才记得下）',
  )
  assert.match(main[0], /不要用 ask_user \/ AskUserQuestion 这类提问工具问要不要推送/)
  // ask_push 的三种情况（c5e5c5d8 起回答从没被记下）：已同意不弹卡；拒绝过再调照样弹卡（用户改口以亲手点的为准）
  assert.ok(pushOf(), '问一次的顶层对话有 ask_push')
  let cards = 0
  const card = { askPush: async () => (cards++, { allow: false }) }
  await promptsOf({}, card, { grants: { rules: [{ rule: 'push:remote', at: '' }] } })
  assert.match((await pushOf()!({})).info, /已经同意推送/)
  const denied = await promptsOf({}, { ...card, policy: { push: 'ask', answered: 'denied', tools: [] } })
  assert.match(denied[0], /已经拒绝过推送[^\n]*明确要求推送时，调用 ask_push 请用户在授权卡上确认一次，不要直接推/)
  assert.match((await pushOf()!({ branch: 'dev' })).info, /用户不推送/)
  assert.equal(cards, 1, '同意过的不弹卡，拒绝过的再弹一次')
  await promptsOf({}, { askPush: async () => null })
  assert.match((await pushOf()!({})).info, /对话被停止了/)
  // Chat 页的对话（没有项目）、项目设置允许 / 禁止推送时都没有这个工具
  await promptsOf({ projectId: '' })
  assert.equal(pushOf(), undefined, 'Chat 页的对话没有 ask_push')
  // 通用约束里的「安全边界」是所有角色都有的；这里只看授权情况那一段不会被子对话的写法盖掉
  assert.doesNotMatch(
    main[0],
    /## 授权情况[\s\S]{0,10}推送：推送、创建 PR、P4 submit、合并到主干由父对话决定，不在你的处理范围内/,
  )

  // 三个选项要有不同的效果：只写「可以推送」时，模型照技能里的「本地先行」只做本地提交，选什么都一样
  const allow = await promptsOf({}, { policy: { push: 'allow', tools: [] } })
  assert.match(
    allow[0],
    /允许直接推送」，这就是用户的授权，不用再问。任务做完、验证通过并在本地提交之后就把当前分支推到它跟踪的远端分支/,
  )
  assert.match(allow[0], /比角色设定、技能里「不推送 \/ 本地先行 \/ 创建 PR 和合并主干要用户明确授权」的默认写法优先/)
  // 允许推送 = 授权里默认包含「推送成功后用 gh 普通合并到主干」，不再要求用户每次单独说「合并到主干」
  assert.match(allow[0], /推送成功后用 GitHub CLI 把该分支普通合并到主干/)
  assert.match(allow[0], /gh pr create --base <主干> --head <当前分支>/, '已有 PR 就复用，没有就新建')
  assert.match(allow[0], /gh pr merge <PR> --merge/, '等检查通过后普通合并')
  assert.match(allow[0], /不 --admin、不绕过检查/, '不强制合并')
  assert.match(allow[0], /也不直接往主干推/, '失败就停，不直接往主干推')
  assert.match(allow[0], /defaultBranchRef/, '主干名从仓库默认分支取，不写死 main')
  assert.doesNotMatch(allow[0], /本仓库是 main/)
  // 有推送收尾时（父对话、Git 仓库有远端）：只让模型照着计划的最后一步做，不另写一条重复的推送步骤
  const allowWrap = await promptsOf({}, { policy: { push: 'allow', tools: [] }, wrapUp: 'push' })
  assert.match(
    allowWrap[0],
    /收尾：推送到远端并合并主干已经在计划的最后一步（面板已经列好，刷新也不会变），照着它做，不要自己再写一条/,
  )
  assert.match(allowWrap[0], /## 收尾：计划的最后一步[\s\S]*推送并合并成功后把这步标完成/)
  assert.match(
    allowWrap[0],
    /由面板加在最后，别删、别挪到前面，也不要自己再写一条重复的收尾步骤/,
    '计划那段也要讲清收尾由面板加',
  )
  // 「定位」段只在真正的父对话（coordinator）里注入，这里构造不出来；
  // 它和授权段读同一个 wrapKind(host)，由复看确认
  assert.doesNotMatch(allow[0], /收尾：推送到远端并合并主干已经在计划的最后一步/, '没有推送收尾时不提这一步')
  // 父对话在独立分支里：推送收尾和「执行目录」那段要一致（先合回原分支再推并合并，不直接推独立分支）
  const allowWt = await promptsOf(
    {},
    { policy: { push: 'allow', tools: [] }, wrapUp: 'push' },
    { worktree: { state: 'active', branch: 'agent-panel/x', path: '/tmp/wt', baseBranch: 'dev' } },
  )
  assert.match(allowWt[0], /计划的最后一步是「收尾：推送到远端并合并主干」：那时先把它合回原分支/)
  assert.match(allowWt[0], /推送归计划的最后一步「收尾：推送到远端并合并主干」：合回原分支之后推送原分支并合并主干/)
  assert.doesNotMatch(allowWt[0], /提交留在这个分支上，由用户决定合并还是丢弃/, '和推送收尾不矛盾')
  // 明确不推送（'none'）：计划里不提收尾这一段，也不提 gh 合并
  const none = await promptsOf({}, { policy: { push: 'deny', tools: [] }, wrapUp: 'none' })
  assert.doesNotMatch(none[0], /## 收尾：计划的最后一步/)
  assert.doesNotMatch(none[0], /gh pr create/)
  // 子对话的推送收尾不成立：子对话永远不碰远端，提示词里不出现 gh 合并流程
  const childWrap = await promptsOf(
    { parentTaskId: 'parent' },
    { policy: { push: 'allow', tools: [] }, wrapUp: 'push' },
  )
  assert.match(childWrap[0], /由父对话决定，不在你的处理范围内/)
  assert.doesNotMatch(childWrap[0], /gh pr create/)
  assert.doesNotMatch(childWrap[0], /完成标准是改动已推送到远端并合并到主干/, '收尾建议段也按 wrapKind 过滤')
  const deny = await promptsOf({}, { policy: { push: 'deny', tools: [] } })
  assert.match(deny[0], /不推送，只做本地提交」。不 push/)
  assert.match(deny[0], /不建 PR、不合并主干/)
  assert.doesNotMatch(deny[0], /ask_push/)
  assert.equal(pushOf(), undefined, '不推送的项目没有 ask_push')
  assert.doesNotMatch(deny[0], /gh pr create/)
  // cherry-pick 目标：只搬这个对话自己的提交 / 改动，不按两条分支的差异同步（用户 2026-10-31 定的）
  const pick = await promptsOf(
    {},
    { policy: { push: 'ask', tools: [], cherryPick: { vcs: 'git', targets: ['release/1.2'] } } },
  )
  assert.match(
    pick[0],
    /## Cherry-pick\n[\s\S]*必须调用 cherry_pick[\s\S]*「release\/1\.2」[\s\S]*只列这个对话里你自己做的提交/,
  )
  assert.match(pick[0], /不要自己跑 git cherry-pick \/ merge \/ rebase/)
  const pickP4 = await promptsOf(
    {},
    { policy: { push: 'ask', tools: [], cherryPick: { vcs: 'p4', targets: ['D:/p4/rel', 'D:/p4/main'] } } },
  )
  assert.match(
    pickP4[0],
    /「D:\/p4\/rel」、「D:\/p4\/main」[\s\S]*建一个对应的 pending。不要 p4 submit，除非用户明确要求/,
  )
  assert.match(pickP4[0], /设了多个目标[\s\S]*targets/, '多个目标时说清怎么选')
  assert.doesNotMatch(pick[0], /设了多个目标/, '只有一个目标时不提选目标')
  assert.doesNotMatch(deny[0], /## Cherry-pick/, '没设目标时不提')

  // 不变量：用真实内置角色拼出各调用者的完整提示（角色设定按 runner 的取参方式 + engine 提示），推送授权只给
  // 用户直接对话的顶层对话；子对话、派出的子任务（含「版本控制」）、工作流节点各拿写给自己的一段。
  // 角色正文不按身份分支、只认这一段，所以这里错一处，「比角色设定优先」就会让它顺手推送并合并主干
  const real: Agent[] = BUILTIN_AGENTS.map((b) => ({
    ...AgentInput.parse({ ...b.agent, includes: b.includes, mounts: b.mounts.map((m) => ({ ...m, agentId: m.key })) }),
    id: b.key,
    origin: `builtin:${b.key}`,
    createdAt: '',
    updatedAt: '',
  }))
  const full = new Map<string, string>()
  // 角色参数照 runner 取：子任务用派单带的 params，对话用任务里选的（这里都是空）
  const keep = (who: string, call: AgentCall) => {
    const role = real.find((a) => a.id === call.agentId)
    full.set(who, `${role ? composeRole(role, real, call.params ?? {}) : ''}\n\n${call.prompt}`)
  }
  const allowAll = { agents: real, policy: { push: 'allow' as const, tools: [] } }
  for (const [who, chat] of [
    ['父对话', { agentId: 'orchestrator' }],
    ['非统筹顶层对话', { agentId: 'worker' }],
    ['子对话', { agentId: 'worker', parentTaskId: 'parent' }],
  ] as const)
    await promptsOf(chat, { ...allowAll, runAgent: async (call) => (keep(who, call), { ok: true, text: '好了' }) })
  // 顶层、子对话派的子任务（协调器、执行把「版本控制」挂成就地用，派它的是无角色的对话或自建角色）
  for (const [who, chat] of [
    ['顶层派', {}],
    ['子对话派', { parentTaskId: 'parent' }],
  ] as const) {
    let spawned = false
    await promptsOf(chat, {
      ...allowAll,
      runAgent: async (call) => {
        autoSubmit(call)
        if (call.step?.slot === 'sub') keep(`${who}的${call.agentId}`, call)
        else if (!spawned) {
          spawned = true
          const ids = call.orch!.spawn([
            { title: '提交', instructions: '本地提交', agent: '版本控制' },
            { title: '清理', instructions: '清理用例', agent: '测试验收', params: { task: '清理用例' } },
          ]).ids
          await call.orch!.wait(ids, 1000)
        }
        return { ok: true, text: '好了' }
      },
    })
  }
  // 工作流运行的节点（父对话 start_workflow 起的，不是子对话）
  {
    const who = '工作流运行的节点'
    const w = Workflow.parse({
      ...{ id: 'rel', createdAt: '', updatedAt: '', name: '发布' },
      flows: [
        {
          id: 'main',
          name: '主流程',
          nodes: [{ id: 'scope', title: '发布范围', agentId: 'vcs' }],
          edges: [
            { id: 'e1', from: 'start', to: 'scope' },
            { id: 'e2', from: 'scope', to: 'end' },
          ],
        },
      ],
    })
    const input = { projectId: 'p', mode: 'workflow', prompt: '发布' }
    const task = { ...newTask(input as never, w, '', 'wf'), id: 'wf', flowRun: FlowRun.parse({ owner: 'p' }) } as Task
    await runEngineTurn({
      ...{ task, workflows: [w], workflow: w, prompt: '发布', changed: () => {}, newId: () => 'x' },
      ...allowAll,
      runAgent: async (call) => {
        autoSubmit(call)
        if (call.agentId === 'vcs') keep(who, call)
        return { ok: true, text: '好了' }
      },
    })
  }
  const auth = /允许直接推送」，这就是用户的授权/
  for (const who of ['父对话', '非统筹顶层对话']) assert.match(full.get(who)!, auth, who)
  const others = ['子对话', '顶层派的vcs', '子对话派的vcs', '顶层派的tester', '工作流运行的节点']
  for (const who of others) assert.doesNotMatch(full.get(who)!, auth, who)
  // 非统筹顶层对话的角色（「执行」）正文写给子对话：执行方式里明说这里没有父对话
  assert.match(full.get('非统筹顶层对话')!, /没有父对话）：推送、PR、合并主干按上面「授权情况」做/)
  assert.doesNotMatch(full.get('父对话')!, /没有父对话）/)
  for (const who of ['顶层派的vcs', '子对话派的vcs'])
    assert.match(full.get(who)!, /## 授权情况\n你是派出的「版本控制」子任务[^\n]*派单没写目标分支就不合并/, who)
  assert.match(full.get('工作流运行的节点')!, /## 授权情况\n你在工作流里执行/)
  assert.match(full.get('顶层派的tester')!, /## 授权情况\n推送、创建 PR、合并主干、P4 submit、合回原分支都不归子任务/)
  // 派单带的 params 真的到了角色设定里：不带时这里是默认的「跑验收」那一套
  assert.match(full.get('顶层派的tester')!, /中间必须停下来等用户确认/)
})

test('搜索排除清单：项目设置里的目录写进提示词，找 Bug 也用同一份 globs', async () => {
  const prompts: string[] = []
  const task = {
    ...newTask({ projectId: 'p', mode: 'chat', prompt: '找一下这个报错' } as never, undefined, '', 's1'),
    id: 's1',
  } as Task
  await runEngineTurn({
    task,
    agents,
    workflows: [],
    prompt: '找一下这个报错',
    // 项目设置里填的（UE 预设）：提示词里要能直接照着拼 -g '!Saved'
    searchExclude: ['Saved', 'Intermediate'],
    changed: () => {},
    newId: () => 'x',
    runAgent: async (call) => {
      autoSubmit(call)
      prompts.push(call.prompt)
      return { ok: true, text: '好了' }
    },
  })
  assert.equal(prompts.length, 1)
  assert.match(prompts[0], /## 搜索（这个项目）/, '通用约束后面带上这个项目的排除清单')
  assert.match(prompts[0], /搜索时排除：[^\n]*Saved/)
  // 排除目录经 rg 的配置文件交给 rg，提示词不再教 -g（用户 2026-11-23）
  assert.doesNotMatch(prompts[0], /-g '!Saved\/'/)
  // 怎么写搜索在系统提示词的「搜索规范」里（shared/search-spec/guide.ts），这里不再教 find 的剪枝（用户 2026-11-27）
  assert.doesNotMatch(prompts[0], /-maxdepth/)
  assert.match(prompts[0], /照「搜索规范」用 rg/)
  assert.match(prompts[0], /找 Bug 在这一层定位时也用同样的排除/, '找 Bug 那段用同一份清单')
  assert.match(prompts[0], /要搜这些目录里的东西就把那个目录写成起点/, '排除目录里的要明确写成起点（用户 2026-11-27）')
  assert.match(prompts[0], /node_modules/, '内置默认清单也在（项目没填时至少挡住依赖和产物）')
})

test('在项目里：找文件、找代码只有一句「用面板的 find」，不列各家工具（ADR 0081，用户 2026-11-25：面板决定走哪条路）', async () => {
  const prompts: string[] = []
  const task = {
    ...newTask({ projectId: 'p', mode: 'chat', prompt: '这个 GM 为啥没效果' } as never, undefined, '', 's1'),
    id: 's1',
  } as Task
  await runEngineTurn({
    task,
    agents,
    workflows: [],
    prompt: '这个 GM 为啥没效果',
    searchExclude: ['Saved'],
    fileIndex: async () => ({ text: 'a.ts' }),
    findCode: async () => ({ text: '没有找到。' }),
    changed: () => {},
    newId: () => 'x',
    runAgent: async (call) => {
      autoSubmit(call)
      prompts.push(call.prompt)
      return { ok: true, text: '好了' }
    },
  })
  const part = prompts[0].slice(prompts[0].indexOf('## 找文件、找代码（这个项目）')).split('\n## ')[0]
  assert.match(part, /用面板的 find/)
  assert.match(part, /搜索时排除：[^\n]*Saved/, '排除目录还在：自己用 rg 时照样知道')
  assert.doesNotMatch(part, /search_lua|lua_code|uetovs|-maxdepth/, '不再列各家工具和 find 的剪枝')
  assert.ok(part.length < 600, '只有几行')
})

test('搜索排除清单：Git 仓库里也只给清单，--no-ignore 这类在搜索规范里说（不再教 find 的剪枝）', async () => {
  const prompts: string[] = []
  const task = {
    ...newTask({ projectId: 'p', mode: 'chat', prompt: '找一下这个报错' } as never, undefined, '', 's1'),
    id: 's1',
  } as Task
  await runEngineTurn({
    task,
    agents,
    workflows: [],
    prompt: '找一下这个报错',
    searchExclude: ['Saved'],
    searchInGit: true,
    changed: () => {},
    newId: () => 'x',
    runAgent: async (call) => {
      autoSubmit(call)
      prompts.push(call.prompt)
      return { ok: true, text: '好了' }
    },
  })
  const part = prompts[0].slice(prompts[0].indexOf('## 搜索（这个项目）'))
  assert.doesNotMatch(part.split('\n## ')[0], /-g '!/, '排除目录经 rg 的配置文件交给 rg，提示词不再教 -g')
  assert.doesNotMatch(part.split('\n## ')[0], /-name 'node_modules'|-maxdepth/, '不再教 find')
  assert.match(part, /node_modules/)
})

/**
 * 跑一轮对话，runAgent 返回「被停止」：克隆出用户截图里那种「CLI 已经答完、面板才把它收掉」的场景
 * （answered=true 时先写 turnDoneAt，等于 runner 已经报过这一轮完成），以及真的没答完就被停掉。
 */
const stoppedChatTurn = async (opts: { answered: boolean; reason: StopReason }) => {
  const task = {
    ...newTask({ projectId: 'p', mode: 'chat', prompt: '做完收尾' } as never, undefined, '', 'kid'),
    id: 'kid',
    parentTaskId: 'parent',
  } as Task
  await runEngineTurn({
    task,
    agents,
    workflows: [],
    prompt: '做完收尾',
    stopReason: () => opts.reason,
    changed: () => {},
    newId: () => 'x',
    runAgent: async () => {
      // 这一轮已经答完：CLI 报过完成、停在等下一句，之后才被合并回收 / 收尾停掉
      if (opts.answered) task.turnDoneAt = new Date().toISOString()
      return { ok: false, stopped: true, error: '已停止' }
    },
  })
  return task
}

test('这一轮已经答完才被收掉：不写「这一轮被中断」，这一轮和任务都是完成', async () => {
  const task = await stoppedChatTurn({ answered: true, reason: 'finish' })
  assert.equal(task.turns.at(-1)?.status, 'done', '这一轮记成完成，不是停止')
  assert.equal(task.status, 'done', '任务状态不被改成 stopped')
  assert.equal(task.stopReason, undefined, '不记停止原因（界面就不会挂「被中断」）')
  // 这一轮答完了，finish 不该写任何系统提示（「这一轮被中断」「已暂停」都是 t() 出来的，这里不看具体语言）
  assert.ok(!task.messages.some((m) => m.role === 'system'), '既没有「这一轮被中断」，也没有「已暂停」')
})

test('真停止：用户自己暂停不写提示行，别的来源（父对话收尾、面板重启之类）照旧写中断说明', async () => {
  const paused = await stoppedChatTurn({ answered: false, reason: 'user' })
  assert.equal(paused.turns.at(-1)?.status, 'stopped')
  assert.equal(paused.status, 'stopped')
  assert.equal(paused.stopReason, 'user')
  // 用户自己按的暂停不写提示行：输入框旁已经有「继续执行」按钮
  assert.ok(!paused.messages.some((m) => m.role === 'system'), '暂停后不再显示「已暂停。点「继续执行」…」')

  // 父对话结束时一起结束、而这一轮没答完：是真的中断，要说清是谁结束的
  const byParent = await stoppedChatTurn({ answered: false, reason: 'parent' })
  assert.equal(byParent.turns.at(-1)?.status, 'stopped')
  assert.equal(byParent.status, 'stopped')
  assert.equal(byParent.stopReason, 'parent')
  assert.ok(
    byParent.messages.some(
      (m) =>
        m.text ===
        t('这一轮被中断：{reason}。{next}从中断的地方接着做，或者在下面输入新的要求。', {
          reason: stopReasonText('parent'),
          next: t('点「继续执行」'),
        }),
    ),
    '原因写成「父对话结束时一起结束」，用户看得出是谁结束的',
  )
})

test('彻底完成后面板收掉进程（finish）：CLI 没来得及报完成也是正常结束，不写「这一轮被中断」', async () => {
  // 用户截图：子对话收尾时显示「这一轮被中断：做完后收尾」。finish 只在子对话彻底完成后才会发，活已经干完了
  const finished = await stoppedChatTurn({ answered: false, reason: 'finish' })
  assert.equal(finished.turns.at(-1)?.status, 'done')
  assert.equal(finished.status, 'done')
  assert.equal(finished.stopReason, undefined)
  assert.ok(!finished.messages.some((m) => m.role === 'system'), '没有任何中断说明')
})

test('子任务：resume 接着之前那个子任务的会话，复看的评审不用从头再读（ADR 0009）', async () => {
  const w = workflow([{ id: 's1', title: '一步', instructions: '一。' }])
  const errors: (string | undefined)[] = []
  const { task, log, host } = makeHost(w, async (call) => {
    if (call.step?.id === 'a/step/s1') {
      const o = call.orch!
      // 角色参数（「测试验收」的 task 这类）随派单走：只认角色声明过的 key 和选项，写错报错而不是按默认值渲染
      errors.push(o.spawn([{ title: '评审', instructions: 'x', agent: '验收', params: { tsk: '清理用例' } }]).error)
      errors.push(o.spawn([{ title: '评审', instructions: 'x', agent: '验收', params: { task: '清理' } }]).error)
      const first = o.spawn([
        { title: '评审', instructions: '看全量 diff', agent: '验收', params: { task: '清理用例' } },
      ]).ids
      await o.wait(first, 1000)
      // 换了角色不能接；不存在的 id 也不能接
      errors.push(o.spawn([{ title: '复看', instructions: '增量', agent: '开发', resume: first[0] }]).error)
      errors.push(o.spawn([{ title: '复看', instructions: '增量', resume: 'nope' }]).error)
      const again = o.spawn([{ title: '复看', instructions: '只看增量', resume: first[0] }]).ids
      await o.wait(again, 1000)
      return '一步结果'
    }
    call.orch?.submitVerdict?.({ verdict: 'pass' })
    return '验收结论：通过'
  })
  const { params } = AgentInput.parse({ name: '验收', params: [{ key: 'task', options: ['跑验收', '清理用例'] }] })
  host.agents = agents.map((a) => (a.id === 'v' ? { ...a, params } : a))
  await runEngineTurn(host)
  const subs = task.steps.filter((s) => s.slot === 'sub')
  assert.equal(subs.length, 2)
  assert.equal(subs[1].session, subs[0].id, '复看记下接着的是哪个会话')
  assert.equal(subs[1].agentId, 'v', '不写 agent 时沿用上一次的角色')
  const calls = log.filter((c) => c.step?.slot === 'sub')
  assert.deepEqual(
    calls.map((c) => c.sessionKey),
    [subs[0].id, subs[0].id],
  )
  assert.match(calls[1].prompt, /之前那个会话的延续/)
  // 参数交给 runner 渲染角色（不传就按默认的「跑验收」），resume 没写 params 时沿用上一次的
  assert.deepEqual(
    calls.map((c) => c.params?.task),
    ['清理用例', '清理用例'],
  )
  assert.match(errors[0] ?? '', /「tsk」不是它的参数[\s\S]*task（跑验收 \/ 清理用例）/)
  assert.match(errors[1] ?? '', /「task」只能写 跑验收 \/ 清理用例/)
  assert.match(errors[2] ?? '', /另一个角色/)
  assert.match(errors[3] ?? '', /不是你派过的子任务/)
})

test('子任务：resume 少写了前缀时按 id 结尾唯一匹配，接着原来的会话跑', async () => {
  const w = workflow([{ id: 's1', title: '一步', instructions: '一。' }])
  const { task, log, host } = makeHost(w, async (call) => {
    if (call.step?.id === 'a/step/s1') {
      const o = call.orch!
      const first = o.spawn([{ title: '查资料', instructions: '查一下' }]).ids
      await o.wait(first, 1000)
      // 模型常把「a/step/s1/sub/h1」写成「sub/h1」：唯一命中就照常接着跑，不该整批失败
      const again = o.spawn([{ title: '复看', instructions: '再看一次', resume: 'sub/h1' }]).ids
      assert.equal(again.length, 1, '唯一后缀命中的那条照常派出去')
      await o.wait(again, 1000)
      return '一步结果'
    }
    return '查到了'
  })
  await runEngineTurn(host)
  const subs = task.steps.filter((s) => s.slot === 'sub')
  assert.equal(subs.length, 2)
  assert.equal(subs[1].session, subs[0].id, '接着的是原来那条子任务的会话')
  const calls = log.filter((c) => c.step?.slot === 'sub')
  assert.deepEqual(
    calls.map((c) => c.sessionKey),
    [subs[0].id, subs[0].id],
  )
})

test('子任务：resume 的后缀能命中多个会话时拒绝，并列出候选', async () => {
  const w = workflow([{ id: 's1', title: '一步', instructions: '一。' }])
  let error = ''
  const { task, host } = makeHost(w, async (call) => {
    if (call.step?.id === 'a/step/s1') {
      const o = call.orch!
      const first = o.spawn([
        { title: '查资料', instructions: '查一下' },
        { title: '查规范', instructions: '查规范' },
      ]).ids
      await o.wait(first, 1000)
      // 两条记录的 id 都以「/sub/h1」结尾（旧数据里层级不同）：不猜，报错列出候选
      task.steps.find((s) => s.id === first[1])!.id = 'old/a/step/s1/sub/h1'
      error = o.spawn([{ title: '接着做', instructions: '继续', resume: 'sub/h1' }]).error ?? ''
      return '一步结果'
    }
    return '查到了'
  })
  await runEngineTurn(host)
  assert.match(error, /多个/)
  assert.match(error, /a\/step\/s1\/sub\/h1/, '报错里列出第一个候选的 id')
  assert.match(error, /old\/a\/step\/s1\/sub\/h1/, '报错里列出第二个候选的 id')
  assert.match(error, /查资料/)
  assert.match(error, /查规范/)
})

test('子任务：resume 的后缀不跨路径段匹配（xsub/h1 不算 sub/h1）', async () => {
  const w = workflow([{ id: 's1', title: '一步', instructions: '一。' }])
  let error = ''
  const { task, host } = makeHost(w, async (call) => {
    if (call.step?.id === 'a/step/s1') {
      const o = call.orch!
      const first = o.spawn([{ title: '查资料', instructions: '查一下' }]).ids
      await o.wait(first, 1000)
      // 只有段边界上的结尾才算：「a/xsub/h1」不是「sub/h1」
      task.steps.find((s) => s.id === first[0])!.id = 'a/xsub/h1'
      error = o.spawn([{ title: '接着做', instructions: '继续', resume: 'sub/h1' }]).error ?? ''
      return '一步结果'
    }
    return '查到了'
  })
  await runEngineTurn(host)
  assert.match(error, /不是你派过的子任务/)
  assert.match(error, /a\/xsub\/h1/, '列表里给的是它真实的 id')
})

test('子任务：resume 找不到时，报错里列出你实际派过的子任务', async () => {
  const w = workflow([{ id: 's1', title: '一步', instructions: '一。' }])
  let error = ''
  const { host } = makeHost(w, async (call) => {
    if (call.step?.id === 'a/step/s1') {
      const o = call.orch!
      const first = o.spawn([{ title: '查资料', instructions: '查一下' }]).ids
      await o.wait(first, 1000)
      error = o.spawn([{ title: '复看', instructions: '继续', resume: 'sub/h9' }]).error ?? ''
      return '一步结果'
    }
    return '查到了'
  })
  await runEngineTurn(host)
  assert.match(error, /不是你派过的子任务/)
  assert.match(error, /用 spawn_agents 返回的 id/)
  assert.match(error, /a\/step\/s1\/sub\/h1/, '给出实际派过的 id，模型下一轮能直接改正')
  assert.match(error, /查资料/, '带上标题，方便对上哪一条')
})

test('子任务：失败后 resume 写它的 id，就在原来那个子任务里重试，不另起一个（用户 2026-10-25）', async () => {
  const w = workflow([{ id: 's1', title: '一步', instructions: '一。' }])
  let tries = 0
  let firstWait: unknown
  const { task, log, host } = makeHost(w, async (call) => {
    if (call.step?.id === 'a/step/s1') {
      const o = call.orch!
      const first = o.spawn([{ title: '查资料', instructions: '查一下' }]).ids
      firstWait = await o.wait(first, 1000)
      const again = o.spawn([{ title: '查资料', instructions: '再查一次', resume: first[0] }]).ids
      assert.deepEqual(again, first, '重试返回的还是原来的 id')
      await o.wait(again, 1000)
      return '一步结果'
    }
    if (call.step?.slot === 'sub') {
      tries++
      if (tries === 1) return { ok: false, error: '连接断开' }
      return '查到了'
    }
    call.orch?.submitVerdict?.({ verdict: 'pass' })
    return '验收结论：通过'
  })
  await runEngineTurn(host)
  const subs = task.steps.filter((s) => s.slot === 'sub')
  assert.equal(subs.length, 1, '只有一条子任务记录')
  assert.equal(subs[0].status, 'done')
  assert.equal(subs[0].output, '查到了')
  assert.equal(subs[0].reruns, 1)
  assert.match(subs[0].brief, /再查一次/)
  const calls = log.filter((c) => c.step?.slot === 'sub')
  assert.deepEqual(
    calls.map((c) => c.sessionKey),
    [subs[0].id, subs[0].id],
    '用的是原来那个会话',
  )
  assert.match(calls[1].prompt, /这是重试[\s\S]*连接断开/)
  assert.match(JSON.stringify(firstWait), /failed/)
})

test('子任务：有中断没做完的子任务时不能另派新的，要 resume 它或先终止（用户 2026-11-02）', async () => {
  const w = workflow([{ id: 's1', title: '一步', instructions: '一。' }])
  const got: Record<string, unknown> = {}
  const { task, host } = makeHost(w, async (call) => {
    if (call.step?.id === 'a/step/s1') {
      const o = call.orch!
      const first = o.spawn([{ title: '调研 worktree', instructions: '查一下' }]).ids
      await o.wait(first, 1000)
      // 模拟父对话停下：这个子任务被打断，落成 pending + interrupted（见 shared/tasks/settle.ts 的 settleStopped）
      const prev = task.steps.find((s) => s.id === first[0])!
      prev.status = 'pending'
      prev.interrupted = true
      // 模型没照续接说明 resume，另派了一个「重派」：拒绝，并列出要接着做的那个
      got.fresh = o.spawn([{ title: 'worktree 深挖重派', instructions: '重新查' }])
      // 终止被打断的那个（它没有在跑的进程）：直接记成已终止，之后才能另派
      // 计划里有一步在等它（spawn_agents 带 step 时面板挂的等待）：终止后这一步要收口，不能永远「等待中」
      applyPlan(task, { steps: [{ title: '补评', status: 'running' }, { title: '接着改' }] })
      bindWait(task, '1', { kind: 'helper', ref: first[0], label: '调研 worktree' })
      got.stop = o.stopHelpers([first[0]], '不需要了')
      got.wait = activePlan(task)!.steps[0].waits[0].state
      got.stepStatus = activePlan(task)!.steps[0].status
      got.after = o.spawn([{ title: '换个方向', instructions: '查别的' }])
      await o.wait((got.after as { ids: string[] }).ids, 1000)
      return '一步结果'
    }
    if (call.step?.slot === 'sub') return '查到了'
    call.orch?.submitVerdict?.({ verdict: 'pass' })
    return '验收结论：通过'
  })
  await runEngineTurn(host)
  const fresh = got.fresh as { ids: string[]; error?: string }
  assert.deepEqual(fresh.ids, [])
  assert.match(fresh.error ?? '', /中断了还没做完[\s\S]*调研 worktree[\s\S]*resume/)
  const stop = got.stop as { ok: boolean; info: string }
  assert.equal(stop.ok, true, stop.info)
  const subs = task.steps.filter((s) => s.slot === 'sub')
  assert.equal(subs[0].status, 'skipped', '被打断的那个记成已终止')
  assert.equal(subs[0].interrupted, false)
  // 用户 2026-11-12 报：终止后等它的那一步一直「等待中」，面板不推、汇报也不交，父子互等
  assert.equal(got.wait, 'failed', '等它的等待项随终止收口')
  assert.equal(got.stepStatus, 'running', '那一步退回进行中，由对话决定重做还是标跳过')
  assert.equal((got.after as { ids: string[] }).ids.length, 1, '终止之后可以另派')
  assert.equal(subs.length, 2, '被拒的那次没有多出记录')
})

test('子对话重试标记：去掉「（重试）」这类标记后和原标题一样', () => {
  assert.equal(retryBase('子对话子任务挪到总结下面（重试）'), '子对话子任务挪到总结下面')
  assert.equal(retryBase('修登录 (retry 2)'), '修登录')
  assert.equal(retryBase('修登录 - 重试'), '修登录')
  assert.equal(retryBase('修登录'), '修登录')
})

test('子任务交回不限字数：全文交回，不截断、不另存文件让派它的 Agent 再去读', async () => {
  const w = workflow([{ id: 's1', title: '一步', instructions: '一。' }])
  // 用户 2026-12-25：「子任务交回不要限制字数」。原来每个最多 4000 字、一批合计 12000 字
  const long = (i: number) => `第 ${i} 份\n${'一条很长的意见。'.repeat(1500)}\n第 ${i} 份的最后一条`
  const saved: string[] = []
  let got: { output?: string }[] = []
  const { task, host } = makeHost(w, async (call) => {
    if (call.step?.id === 'a/step/s1') {
      const { ids } = call.orch!.spawn([1, 2, 3].map((i) => ({ title: `查 ${i}`, instructions: '查' })))
      got = (await call.orch!.wait(ids, 1000)).done
      return '一步结果'
    }
    return long(Number(call.step!.title.slice(-1)))
  })
  host.saveHandoff = async (step, text) => {
    saved.push(step.id + text.length)
    return '/tmp/handoff/h1.md'
  }
  await runEngineTurn(host)
  const all = [1, 2, 3].map(long)
  assert.deepEqual(
    task.steps.filter((s) => s.slot === 'sub').map((s) => s.output),
    all,
  )
  assert.deepEqual(
    got.map((x) => x.output),
    all,
  )
  assert.deepEqual(saved, [])
})

test('节点交给下游的输出超过上限：完整内容存成文件并写明路径；存不了就整段交，不悄悄截掉后半段', async () => {
  const long = `结论\n${'一条很长的说明。'.repeat(700)}\n最后一条`
  const run = async (save: () => Promise<string>) => {
    const { task, host } = makeHost(workflow([{ id: 's1', title: '一步', instructions: '一。' }]), async () => long)
    host.saveHandoff = save
    await runEngineTurn(host)
    return task.steps.find((s) => s.id === 'a/step/s1')!.output
  }
  const cut = await run(async () => '/tmp/handoff/s1.md')
  assert.ok(cut.startsWith('结论') && cut.length < long.length)
  assert.match(cut, /完整内容在文件 \/tmp\/handoff\/s1\.md/)
  const whole = await run(async () => {
    throw new Error('ENOENT')
  })
  assert.equal(whole, long)
})

test('子任务：被停止时标成打断，不像没开始过', async () => {
  const w = workflow([{ id: 's1', title: '一步', instructions: '一。' }])
  const { task, host } = makeHost(w, (call) => {
    if (call.step?.id === 'a/step/s1') {
      const ids = call.orch!.spawn([{ title: '评审', instructions: '看 diff' }]).ids
      return call.orch!.wait(ids, 1000).then(() => '一步结果')
    }
    return { ok: false as const, stopped: true, error: '' }
  })
  await runEngineTurn(host)
  const sub = task.steps.find((s) => s.slot === 'sub')!
  assert.equal(sub.status, 'pending')
  assert.equal(sub.interrupted, true)
})

test('子任务：派「评审」时面板把改动附进提示词，复看只附上一轮之后的增量', async () => {
  const w = workflow([{ id: 's1', title: '一步', instructions: '一。' }])
  const since: (string | undefined)[] = []
  const { task, log, host } = makeHost(w, async (call) => {
    if (call.step?.id === 'a/step/s1') {
      const o = call.orch!
      const bare = o.spawn([{ title: '评审', instructions: '看改动', agent: '评审' }])
      assert.equal(bare.ids.length, 0, '第一次评审没带交接单要拒绝')
      assert.match(bare.error!, /goal（需求和验收标准）、checks/)
      const first = o.spawn([
        {
          title: '评审',
          instructions: '看改动',
          agent: '评审',
          review: { goal: '按钮改成蓝色', checks: 'npm run typecheck：通过', focus: '暗色主题', files: ['a.ts'] },
        },
      ]).ids
      await o.wait(first, 1000)
      const again = o.spawn([{ title: '复看', instructions: '处置：R1 已修', resume: first[0] }]).ids
      await o.wait(again, 1000)
      return '一步结果'
    }
    call.orch?.submitVerdict?.({ verdict: 'pass' })
    return '验收结论：通过\n必须处置：无'
  })
  host.agents = [...agents, { ...agent('r', '评审'), origin: 'builtin:reviewer' }]
  let n = 0
  const scoped: (string[] | undefined)[] = []
  host.reviewDiff = async (s, files) => {
    since.push(s)
    scoped.push(files)
    n++
    return { snapshot: `tree${n}`, head: `head${n}`, stat: ' a.ts | 2 +-', diff: `@@ 第 ${n} 次的差异 @@` }
  }
  await runEngineTurn(host)
  assert.deepEqual(since, [undefined, 'tree1'], '复看和上一轮的快照比')
  assert.deepEqual(scoped, [['a.ts'], undefined], '交接单点名的文件只取它们的差异')
  const calls = log.filter((c) => c.step?.slot === 'sub')
  assert.match(calls[0].prompt, /这次的全部改动/)
  // ADR 0013：对话整理的交接单写进评审的提示词；只评 + / - 的行；动手角色的段落不给评审
  assert.match(calls[0].prompt, /## 评审交接单（派你的对话整理）/)
  assert.match(calls[0].prompt, /### 要达成什么、验收标准\n按钮改成蓝色/)
  assert.match(calls[0].prompt, /### 已经跑过的检查\nnpm run typecheck：通过/)
  assert.match(calls[0].prompt, /只评以 \+ \/ - 开头的行/)
  assert.doesNotMatch(calls[0].prompt, /## 通用要求/, '评审不带写给动手角色的通用要求')
  assert.match(calls[0].prompt, /第 1 次的差异/)
  assert.match(calls[1].prompt, /上一轮评审之后的增量/)
  assert.match(calls[1].prompt, /第 2 次的差异/)
  assert.deepEqual(
    task.steps.filter((s) => s.slot === 'sub').map((s) => [s.snapshot, s.snapshotHead]),
    [
      ['tree1', 'head1'],
      ['tree2', 'head2'],
    ],
  )
})

test('子任务：评审交接单点名和哪个分支比，复看还是只看上一轮之后的；取不到差异写明让它自己取', async () => {
  const w = workflow([{ id: 's1', title: '一步', instructions: '一。' }])
  const { host, log } = makeHost(w, async (call) => {
    if (call.step?.id === 'a/step/s1') {
      const o = call.orch!
      const brief = { goal: '登录改版', checks: '没跑' }
      const spec = { title: '评审', instructions: '看改动', agent: '评审' }
      const first = o.spawn([{ ...spec, review: { ...brief, base: 'dev' } }]).ids
      await o.wait(first, 1000)
      await o.wait(o.spawn([{ title: '复看', instructions: 'R1 已修', resume: first[0] }]).ids, 1000)
      await o.wait(o.spawn([{ ...spec, review: { ...brief, base: 'gone' } }]).ids, 1000)
      return '一步结果'
    }
    call.orch?.submitVerdict?.({ verdict: 'pass' })
    return '看完了'
  })
  host.agents = [...agents, { ...agent('r', '评审'), origin: 'builtin:reviewer' }]
  const asked: unknown[][] = []
  host.reviewDiff = async (since, files, base) => {
    asked.push([since, files, base])
    // 复看时只改了一张图：列得出来、没有能附的差异
    return base === 'gone' ? null : { snapshot: 'tree1', stat: ' a.ts | 2 +-', diff: since ? '' : '@@ 差异 @@' }
  }
  await runEngineTurn(host)
  assert.deepEqual(asked, [
    [undefined, undefined, 'dev'],
    ['tree1', undefined, undefined],
    [undefined, undefined, 'gone'],
  ])
  const prompts = log.filter((c) => c.step?.slot === 'sub').map((c) => c.prompt)
  assert.match(prompts[0], /相对「dev」的改动（含还没提交的，不只派评审的对话改的）/)
  assert.match(prompts[1], /上一轮评审之后的增量/)
  assert.match(prompts[1], /没有能附的差异/)
  assert.doesNotMatch(prompts[1], /差异太长/, '以前都写成差异太长，评审白找一遍')
  assert.match(prompts[2], /取不出相对「gone」的差异/)
})

test('子任务：接着的那次评审没交结论，复看从上一次交了结论的比起，不漏掉中间那段', async () => {
  const w = workflow([{ id: 's1', title: '一步', instructions: '一。' }])
  const since: (string | undefined)[] = []
  let runs = 0
  const { host, log } = makeHost(w, async (call) => {
    if (call.step?.id === 'a/step/s1') {
      const o = call.orch!
      const review = { goal: '按钮改成蓝色', checks: 'npm run typecheck：通过' }
      const first = o.spawn([{ title: '评审', instructions: '看改动', agent: '评审', review }]).ids
      await o.wait(first, 1000)
      for (const title of ['复看', '再复看']) {
        const next = o.spawn([{ title, instructions: '处置：R1 已修', resume: first[0] }]).ids
        await o.wait(next, 1000)
      }
      return '一步结果'
    }
    // 第二次评审出错，没交结论
    if (++runs === 2) throw new Error('接口报错')
    call.orch?.submitVerdict?.({ verdict: 'pass' })
    return '看完了'
  })
  host.agents = [...agents, { ...agent('r', '评审'), origin: 'builtin:reviewer' }]
  host.reviewDiff = async (s) => {
    since.push(s)
    // 不是 git 的项目自己说附的是什么（接不上上一轮时是整份），不能照「有上一轮」写成增量
    const whole = since.length === 3 && { what: '这次改过的文件的改动', note: '上一轮评审接不上了：留底清掉了。' }
    return { snapshot: `tree${since.length}`, stat: ' a.ts | 2 +-', diff: '@@ 差异 @@', ...whole }
  }
  await runEngineTurn(host)
  assert.deepEqual(since, [undefined, 'tree1', 'tree1'])
  const last = log.filter((c) => c.step?.slot === 'sub').at(-1)!.prompt
  assert.match(last, /面板已经取好了这次改过的文件的改动，不用再自己取 diff。\n上一轮评审接不上了：留底清掉了。/)
  assert.doesNotMatch(last, /上一轮评审之后的增量/)
})

const graph = (nodes: string[], edges: [string, string][]): Workflow =>
  Workflow.parse({
    id: 'wf',
    createdAt: '',
    updatedAt: '',
    name: '图',
    mainAgentId: 'm',
    dispatch: false,
    flows: [
      {
        id: 'main',
        name: '主流程',
        nodes: nodes.map((id) => ({ id, title: id, agentId: 'w', instructions: `做 ${id}。` })),
        edges: edges.map(([from, to], i) => ({ id: `e${i}`, from, to })),
      },
    ],
  })

test('流程图里有环：环上的节点互相等待，任务判失败并说出是哪些节点，不当成功', async () => {
  // b 等 a 和 c，c 又等 b：b、c 永远开始不了
  const w = graph(
    ['a', 'b', 'c'],
    [
      ['start', 'a'],
      ['a', 'b'],
      ['c', 'b'],
      ['b', 'c'],
      ['b', 'end'],
    ],
  )
  const { task, host } = makeHost(w, () => '完成')
  await runEngineTurn(host)
  assert.equal(task.status, 'failed')
  assert.ok(
    task.messages.some((m) => m.error && /环/.test(m.text) && /「b」/.test(m.text)),
    '错误写明环上的节点',
  )
})

test('节点里抛异常：按失败收口、叫停并行的另一支，不让异常把整轮直接抛出去', async () => {
  const w = graph(
    ['boom', 'slow'],
    [
      ['start', 'boom'],
      ['start', 'slow'],
      ['boom', 'end'],
      ['slow', 'end'],
    ],
  )
  let slowDone = false
  const { task, host } = makeHost(w, async (call) => {
    if (call.step?.id === 'boom') throw new Error('炸了')
    await new Promise((r) => setTimeout(r, 30))
    slowDone = true
    return '慢的完成'
  })
  await runEngineTurn(host)
  assert.equal(task.status, 'failed')
  assert.ok(slowDone, '等并行的另一支结束才收口，不提前释放')
  assert.equal(host.halted, true, '叫停了其余分支')
  assert.ok(task.messages.some((m) => m.error && /炸了/.test(m.text)))
})
