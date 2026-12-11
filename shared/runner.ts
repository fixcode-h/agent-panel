/**
 * 模拟执行：按工作流节点生成示例输出，不调用 CLI。
 * 只给在线演示用，正式版不会打包进去。真实执行见 server/exec/runner.ts。
 */
import type { Agent, FileChange, Task, TaskMessage, TaskStep, ToolUse, Workflow, Settings } from './schema.ts'
import { getCli } from './clis.ts'
import { agentPermission, agentRun, cliSettings, defaultCli, defaultSettings } from './settings.ts'
import { runEngineTurn, system } from './engine/index.ts'
import type { AgentCall, AgentResult } from './engine/host.ts'
import { mergeChanges, stepUsage } from './task.ts'
import { withFlowAsk } from './flow/ask.ts'
import { withTaskModel } from './tasks/run.ts'
import { composeRole, nodeAgentRun } from './agents/role.ts'
import { isDefaultWorkflow } from './builtin/default.ts'
import { EVOLUTION_LANG, HELPER_SCOPE_MARK, demoEvolution } from './tasks/export.ts'
import { LESSON_REVIEW_LANG } from './lesson-review.ts'
import { DIAGNOSIS_LANG, demoDiagnosis } from './diagnosis.ts'
import type { Picks } from './flow/stage-report.ts'

export interface RunContext {
  task: Task
  agents: Agent[]
  workflows: Workflow[]
  workflow?: Workflow
  /** 本轮的用户输入 */
  prompt: string
  /** 是否是任务的第一轮 */
  first: boolean
  /** 「继续流程」：见 EngineHost.resume */
  resume?: boolean
  sleep: (ms: number) => Promise<void>
  stopped: () => boolean
  /** task 被原地修改后调用；flush 表示到了值得落盘的节点 */
  changed: (flush?: boolean) => void
  newId: () => string
  /** 用来生成节点里显示的启动命令，和真实执行时拼的一样 */
  settings?: Settings
}

/** 和真实执行一样记下启动命令，演示里也能看到、复制 */
function recordCommand(ctx: RunContext, call: AgentCall) {
  const found = ctx.agents.find((a) => a.id === call.agentId)
  if (!found) return
  const agent =
    call.tier !== undefined
      ? nodeAgentRun(found, call.tier, defaultCli(ctx.settings ?? defaultSettings()))
      : withTaskModel(found, ctx.task)
  const role = composeRole(agent, ctx.agents, call.params ?? (call.step ? {} : ctx.task.params))
  const s = ctx.settings ?? defaultSettings()
  const run = agentRun(agent, s)
  const def = getCli(run.cli)
  if (!def) return
  const cs = cliSettings(s, run.cli)
  const argv = [
    cs.command,
    ...def.buildArgs({
      model: run.model,
      effort: run.effort,
      permission: agentPermission(agent, s),
      extraArgs: [...cs.extraArgs, ...agent.extraArgs],
      resume: ctx.task.sessions[call.sessionKey],
      systemPrompt: def.systemPromptFlag && role.trim() ? '<角色设定>' : undefined,
    }),
  ]
  const owner = call.step && ctx.task.steps.find((x) => x.id === call.step!.id)
  if (owner) owner.command = argv
  else ctx.task.command = argv
}

// ---- 模拟输出 ----

type Kind = 'plan' | 'backend' | 'frontend' | 'test' | 'review' | 'other'
function kindOf(title: string): Kind {
  if (/分析|拆分|需求|规划|设计|定位/.test(title)) return 'plan'
  if (/接口|API|后端|数据|服务/i.test(title)) return 'backend'
  if (/页面|前端|交互|界面|UI|样式/i.test(title)) return 'frontend'
  if (/测试|复现|验证/.test(title)) return 'test'
  if (/验收|审查|检查|评审|review/i.test(title)) return 'review'
  return 'other'
}

interface Output {
  tools: ToolUse[]
  changes: FileChange[]
  text: string
}

function stepOutput(step: TaskStep, task: Task, prompt: string, agents: Agent[], reviewing: boolean): Output {
  if (reviewing) return reviewOutput(step)
  const name = (id: string) => agents.find((a) => a.id === id)?.name ?? '未知 Agent'
  const origin = task.messages.find((m) => m.role === 'user')?.text ?? prompt
  const need = origin.length > 60 ? origin.slice(0, 60) + '…' : origin
  switch (kindOf(step.title)) {
    case 'plan': {
      const rest = task.steps.filter((s) => s.parentId === step.parentId && s.id !== step.id && s.status === 'pending')
      return {
        tools: [
          { kind: 'read', label: 'README.md', detail: '' },
          {
            kind: 'search',
            label: 'feature · *.ts',
            detail: '找到 6 个相关文件',
            input: 'rg -l "feature" --type ts',
            output:
              'server/routes/index.ts\nserver/routes/feature.ts\nshared/schema.ts\nweb/src/pages/Detail.tsx\nweb/src/lib/api.ts\ntests/feature.test.ts',
          },
        ],
        changes: [],
        text:
          `需求：${need}\n\n已经读过项目结构和相关代码，拆分如下：\n\n` +
          (rest.length
            ? rest.map((s, i) => `${i + 1}. **${s.title}**，交给 @${name(s.agentId)}`).join('\n')
            : '1. 直接实现并自测') +
          `\n\n验收标准：功能可用、已有测试不回归、新增逻辑有测试覆盖。`,
      }
    }
    case 'backend':
      return {
        tools: [
          { kind: 'read', label: 'server/routes/index.ts', detail: '' },
          { kind: 'edit', label: 'server/routes/feature.ts', detail: '+48 -3' },
          {
            kind: 'edit',
            label: 'shared/schema.ts',
            detail: '+4 -1',
            input:
              '@@ -12,6 +12,9 @@ export const TaskInput = z.object({\n   title: z.string().trim().min(1),\n-  note: z.string().optional(),\n+  note: z.string().max(500).optional(),\n+  /** 新功能的开关 */\n+  feature: z.boolean().default(false),\n+  tags: z.array(z.string()).max(10).default([]),\n })\n \n export type TaskInput = z.infer<typeof TaskInput>',
          },
          {
            kind: 'run',
            label: 'npm run typecheck',
            detail: '通过',
            input: 'npm run typecheck',
            output: '> app@1.0.0 typecheck\n> tsc --noEmit',
          },
        ],
        changes: [
          { path: 'server/routes/feature.ts', add: 48, del: 3 },
          { path: 'shared/schema.ts', add: 4, del: 1 },
        ],
        text: "接口已经实现：新增路由并在 `shared/schema.ts` 里补了入参校验，非法参数会返回 `400` 和具体原因。类型检查通过。\n\n```ts\napp.post('/api/feature', async (c) => {\n  const input = TaskInput.parse(await c.req.json())\n  return c.json(await createFeature(input), 201)\n})\n```\n\n```mermaid\nflowchart LR\n  A[页面] -->|POST /api/feature| B[路由]\n  B --> C{校验}\n  C -->|通过| D[(数据)]\n  C -->|失败| E[400]\n```",
      }
    case 'frontend':
      return {
        tools: [
          { kind: 'read', label: 'web/src/pages/Detail.tsx', detail: '' },
          { kind: 'edit', label: 'web/src/components/FeatureButton.tsx', detail: '+86' },
          { kind: 'edit', label: 'web/src/pages/Detail.tsx', detail: '+14 -2' },
        ],
        changes: [
          { path: 'web/src/components/FeatureButton.tsx', add: 86, del: 0 },
          { path: 'web/src/pages/Detail.tsx', add: 14, del: 2 },
        ],
        text: '页面已对接上一步的接口：新增按钮组件，处理了加载中、成功和失败三种状态，移动端宽度下也检查过布局。',
      }
    case 'test':
      return {
        tools: [
          { kind: 'edit', label: 'tests/feature.test.ts', detail: '+40' },
          {
            kind: 'run',
            label: 'npm test',
            detail: '24 passed',
            input: 'npm test',
            output:
              ' ✓ tests/schema.test.ts (8)\n ✓ tests/routes.test.ts (11)\n ✓ tests/feature.test.ts (5)\n\n Test Files  3 passed (3)\n      Tests  24 passed (24)\n   Duration  1.82s',
          },
        ],
        changes: [{ path: 'tests/feature.test.ts', add: 40, del: 0 }],
        text: '补了 5 个测试用例，全部 24 个测试通过：\n\n| 用例 | 覆盖的情况 |\n| --- | --- |\n| 正常提交 | 返回 201 和新记录 |\n| 重复提交 | 返回 409 |\n| 参数错误 | 返回 400 和字段说明 |\n\n运行方式：\n\n```bash\nnpm test -- tests/feature.test.ts\n```',
      }
    case 'review':
      return {
        tools: [{ kind: 'run', label: 'git diff --stat', detail: `${task.changes.length} 个文件` }],
        changes: [],
        text: '逐条对照验收标准检查：\n\n- 功能可用 ✓\n- 已有测试没有回归 ✓\n- 新增逻辑有测试覆盖 ✓\n\n可以交付。',
      }
    default:
      return {
        tools: [
          { kind: 'read', label: 'src/index.ts', detail: '' },
          { kind: 'edit', label: 'src/index.ts', detail: '+20 -4' },
        ],
        changes: [{ path: 'src/index.ts', add: 20, del: 4 }],
        text: `「${step.title}」已完成。`,
      }
  }
}

/** 模拟验收：第一轮不通过，之后通过，用来演示退回完善的过程 */
function reviewOutput(step: TaskStep): Output {
  const fail = step.round === 1
  return {
    tools: [
      { kind: 'run', label: 'git diff --stat', detail: '3 个文件' },
      { kind: 'run', label: 'npm test', detail: fail ? '1 failed, 23 passed' : '24 passed' },
    ],
    changes: [],
    text: fail
      ? '检查了改动和测试结果：\n\n- 主要功能已实现 ✓\n- 重复提交时没有给出提示 ✗\n- 新增逻辑缺少失败场景的测试 ✗\n\n验收结论：不通过'
      : '复查了上一轮提出的问题：\n\n- 重复提交已有提示 ✓\n- 补上了失败场景的测试 ✓\n\n验收结论：通过',
  }
}

/** 模拟的思考过程，按输出内容挑一句 */
function thoughtFor(out: Output) {
  if (out.tools.some((t) => t.kind === 'edit'))
    return '先读一下相关文件，确认现有的写法和命名，再按同样的风格改。改完跑一遍检查，确认没有影响其他地方。'
  if (/验收结论/.test(out.text)) return '对照验收标准逐条检查：先看改动范围，再跑测试，最后确认有没有遗漏的场景。'
  return '先搞清楚需求和项目结构，找到相关的代码，再决定怎么拆分和回答。'
}

/** 模拟用量：每次调用读一遍上下文（大部分命中缓存），输出按字数估算 */
function fakeUsage(ctx: RunContext, agentId: string, text: string, step?: TaskStep) {
  const input = 30000 + Math.round(Math.random() * 6000) + ctx.task.messages.length * 400
  const read = Math.round(input * (0.72 + Math.random() * 0.18))
  const out = Math.round(text.length * 0.9) + 120
  const a = agent(ctx, agentId)
  // 任务的累计和节点自己的都记一份，右栏点了节点时只看节点的
  for (const u of step ? [ctx.task.usage, stepUsage(step, a.model)] : [ctx.task.usage]) {
    u.inputTokens += input
    u.cacheReadTokens = (u.cacheReadTokens ?? 0) + read
    u.cacheWriteTokens = (u.cacheWriteTokens ?? 0) + Math.round((input - read) * 0.6)
    u.outputTokens += out
  }
  a.context = input + out
  a.outputTokens += out
  if (step?.usage) Object.assign(step.usage, { context: a.context, window: a.window, model: a.model })
}

const agent = (ctx: RunContext, id: string) => {
  // 和真实执行一样记下实际用的模型，右栏「上下文」里显示
  const found = ctx.agents.find((x) => x.id === id)
  const a = found && withTaskModel(found, ctx.task)
  const model = a ? agentRun(a, ctx.settings ?? defaultSettings()).model : ''
  return (ctx.task.usage.agents[id] ??= {
    context: 0,
    window: 200_000,
    model,
    tps: 0,
    lastTps: 0,
    outputTokens: 0,
    genMs: 0,
    // 会话栏的上下文细分：演示里按真实对话常见的那几样面板工具摆出来
    parts: {
      cli: found?.cli || 'claude',
      system: 2400,
      tools: DEMO_PANEL_TOOLS.map(([name, chars]) => ({ name, chars })),
      deferred: [
        { name: 'knowledge_record', chars: 900 },
        { name: 'list_peers', chars: 420 },
        { name: 'app_do', chars: 1300 },
      ],
    },
  })
}

/** 演示用的面板工具和各自的说明字数 */
const DEMO_PANEL_TOOLS: [string, number][] = [
  ['ask_user', 1900],
  ['spawn_agents', 3600],
  ['wait_results', 900],
  ['run_background', 1400],
  ['set_plan', 1700],
  ['get_status', 500],
  ['send_message', 700],
  ['more_tools', 800],
]

/** 一条 Agent 消息：先思考，再逐个出现工具调用，最后逐段输出文字；输出时显示模拟的速度 */
async function speak(ctx: RunContext, agentId: string, step: string, out: Output) {
  const msg: TaskMessage = {
    id: ctx.newId(),
    role: 'agent',
    agentId,
    step,
    text: '',
    tools: [],
    thinking: '',
    at: new Date().toISOString(),
  }
  ctx.task.messages.push(msg)
  ctx.changed()
  const a = agent(ctx, agentId)
  const stream = async (text: string, put: (s: string) => void) => {
    for (let i = 0; i < text.length; i += 4) {
      await ctx.sleep(40)
      if (ctx.stopped()) return false
      put(text.slice(0, i + 4))
      a.tps = Math.round((38 + Math.random() * 30) * 10) / 10
      a.lastTps = a.tps
      a.genMs += 40
      ctx.changed()
    }
    a.tps = 0
    return true
  }
  const t0 = Date.now()
  if (!(await stream(thoughtFor(out), (s) => (msg.thinking = s)))) return false
  msg.thinkingMs = Date.now() - t0
  for (const t of out.tools) {
    const at = Date.now()
    await ctx.sleep(450)
    if (ctx.stopped()) return false
    msg.tools.push({ ...t, ms: Date.now() - at })
    ctx.changed()
  }
  const owner = step ? ctx.task.steps.find((x) => x.id === step) : undefined
  mergeChanges(ctx.task.changes, out.changes)
  if (owner) mergeChanges((owner.changes ??= []), out.changes)
  if (!(await stream(out.text, (s) => (msg.text = s)))) return false
  fakeUsage(ctx, agentId, out.text, owner)
  ctx.changed(true)
  return true
}

/** 模拟调用一个 Agent */
async function fakeAgent(ctx: RunContext, call: AgentCall): Promise<AgentResult> {
  const { task } = ctx
  recordCommand(ctx, call)
  await ctx.sleep(300 + Math.random() * 500)
  if (ctx.stopped()) return { ok: false, stopped: true, error: '已停止' }
  let out: Output
  if (call.step) {
    const fixing = call.prompt.startsWith('验收没有通过')
    out = fixing
      ? {
          tools: [
            { kind: 'edit', label: 'web/src/components/FeatureButton.tsx', detail: '+12 -2' },
            { kind: 'edit', label: 'tests/feature.test.ts', detail: '+18' },
            { kind: 'run', label: 'npm test', detail: '24 passed' },
          ],
          changes: [
            { path: 'web/src/components/FeatureButton.tsx', add: 12, del: 2 },
            { path: 'tests/feature.test.ts', add: 18, del: 0 },
          ],
          text: '按验收意见修改：重复提交时按钮进入禁用状态并提示「正在提交」，补了失败场景的测试，全部测试通过。',
        }
      : stepOutput(call.step, task, ctx.prompt, ctx.agents, !!call.reviewing)
  } else {
    const need = ctx.prompt.length > 80 ? ctx.prompt.slice(0, 80) + '…' : ctx.prompt
    const last = [...task.changes].reverse().find((c) => !/test/.test(c.path))?.path ?? task.changes.at(-1)?.path
    out = ctx.first
      ? {
          tools: [
            { kind: 'search', label: 'cart', detail: '找到 4 个相关文件' },
            { kind: 'read', label: 'src/store/cart.ts', detail: '' },
          ],
          changes: [],
          text: `关于「${need}」：\n\n我先看了相关代码。真实执行时，这里会是 Agent 基于项目代码给出的完整回答；你可以在下面继续追问，或者让它直接动手修改。`,
        }
      : {
          tools: [{ kind: 'edit', label: last ?? 'src/index.ts', detail: '+6 -4' }],
          changes: [{ path: last ?? 'src/index.ts', add: 6, del: 4 }],
          // 演示总结（shared/summary/card.ts）：真实 Agent 按「总结格式」写；子对话写详细的 Markdown 总结，其余写卡片
          text: task.parentTaskId
            ? [
                `收到：「${need}」，已经按要求调整。`,
                '',
                `## 功能｜${need}`,
                '',
                '### 需求',
                need,
                '',
                '### 修改方案',
                `按要求调整了相关逻辑，改动集中在 \`${last ?? 'src/index.ts'}\`，没有动其他模块。`,
                '',
                '### 怎么用',
                '刷新页面后直接生效，不用改设置。',
                '',
                '### 改动明细',
                `- \`${last ?? 'src/index.ts'}\`（+6 -4）：调整了对应的处理逻辑`,
                '',
                '### 影响',
                '只影响这一处功能，其他页面不变。',
                '',
                '### 验证',
                '演示环境未真实运行检查。',
                '',
                '### 遗留',
                '无',
              ].join('\n')
            : [
                `收到：「${need}」，已经按要求调整。`,
                '',
                `### 功能｜${need}`,
                `- **做了什么**：按要求调整了相关逻辑，改动集中在 \`${last ?? 'src/index.ts'}\``,
                '- **怎么用**：刷新页面后直接生效，不用改设置',
                `- **改动**：\`${last ?? 'src/index.ts'}\`（+6 -4）`,
                '- **验证**：演示环境未真实运行检查',
                '- **遗留**：无',
                '- **要你处理**：看一眼效果，还要改可以继续说',
              ].join('\n'),
        }
  }
  // 演示权限请求：对话里提到「安装」时，先请你确认一条命令，确认后才接着输出
  if (!call.step && /安装|install/i.test(ctx.prompt)) {
    const id = ctx.newId()
    ;(task.requests ??= []).push({
      id,
      step: '',
      agentId: call.agentId,
      kind: 'command',
      title: '运行命令：npm install --save dayjs',
      detail: '安装日期处理库（在线演示，不会真的执行）',
      options: [],
      at: new Date().toISOString(),
    })
    ctx.changed(true)
    while (task.requests.some((r) => r.id === id)) {
      if (ctx.stopped()) {
        task.requests = task.requests.filter((r) => r.id !== id)
        return { ok: false, stopped: true, error: '已停止' }
      }
      await new Promise((r) => setTimeout(r, 300))
    }
  }
  // 演示 /createtool：弹出保存弹窗（ADR 0082），用户选完再接着输出
  if (!call.step && ctx.first && /\/createtool|做成工具|自建工具/.test(ctx.prompt) && !(await demoSaveTool(ctx, call)))
    return { ok: false, stopped: true, error: '已停止' }
  // 演示提问：对话里说「问我」时，先问你一个问题（换掉输入框），回答、不回答或关掉（暂停）后才接着输出
  if (!call.step && /问我|ask me/i.test(ctx.prompt)) {
    const id = ctx.newId()
    ;(task.requests ??= []).push({
      id,
      step: '',
      agentId: call.agentId,
      kind: 'question',
      title: '日期显示用哪种格式？',
      detail: '',
      options: ['2026-10-24', '10月24日'],
      at: new Date().toISOString(),
    })
    ctx.changed(true)
    // 和真实的保活 CLI 一样：卡在等回答时停止信号收不掉这个提问，只能靠停止接口把它作废
    while (task.requests.some((r) => r.id === id)) await new Promise((r) => setTimeout(r, 300))
    // 关掉提问就是暂停：请求被停止接口收掉了，这一轮到此为止
    if (ctx.stopped()) return { ok: false, stopped: true, error: '已停止' }
  }
  // 演示工作流里提问关着时的「待你决定」（shared/flow/ask.ts）：节点的要求里说「问我」时记一条，流程照常往下走
  if (call.step && !call.reviewing && !task.askUser && /问我|ask me/i.test(ctx.prompt))
    demoFlowAsk(task, call.step.id, call.agentId, ctx.newId())
  if (!call.step && ctx.first)
    task.todos = [
      { text: '搜索相关代码', status: 'done', agentId: call.agentId },
      { text: '阅读实现', status: 'done', agentId: call.agentId },
      { text: '整理回答', status: 'running', agentId: call.agentId },
    ]
  // 演示派子 Agent：测试类的节点把单元测试和接口回归分给两个子 Agent 同时跑，等它们回来再总结
  if (call.step && call.orch && call.step.slot !== 'sub' && kindOf(call.step.title) === 'test') {
    const { ids } = call.orch.spawn([
      { title: '单元测试', instructions: '补齐新增逻辑的单元测试并运行。' },
      { title: '接口回归', instructions: '跑一遍接口的回归测试，记录失败的用例。' },
    ])
    if (ids.length) {
      const got = await call.orch.wait(ids, 120_000)
      if (ctx.stopped()) return { ok: false, stopped: true, error: '已停止' }
      out = {
        ...out,
        text: `${out.text}\n\n两个子 Agent 的结果：${got.done.map((d) => `「${d.title}」${d.status === 'done' ? '通过' : '未完成'}`).join('，')}。`,
      }
    }
  }
  // 演示对话里派子角色：排查原因类的提问，把复现和翻代码分给两个子角色同时做，对话里显示成可展开的「子任务」
  if (!call.step && call.orch && ctx.first && !task.parentTaskId && /原因|排查/.test(ctx.prompt)) {
    const { ids } = call.orch.spawn([
      { title: '复现问题', instructions: '按描述的操作步骤复现，记录出现的条件。' },
      { title: '查找相关代码', instructions: '找出相关的状态更新和渲染代码，列出可疑的地方。' },
    ])
    if (ids.length) {
      const got = await call.orch.wait(ids, 120_000)
      if (ctx.stopped()) return { ok: false, stopped: true, error: '已停止' }
      out = {
        ...out,
        text: `${out.text}\n\n子角色的结果：${got.done.map((d) => `「${d.title}」${d.status === 'done' ? '完成' : '未完成'}`).join('，')}。`,
      }
    }
  }
  // 子任务的 AI 分析（子任务窗口里的「AI 分析」）：演示里给出四类结论，不要求工作流修改建议块。
  // 只认 helperPrompt 写在开头的那行标记：不能认问题里的某句话——整体分析的 focus 是用户自己填的，
  // 写一句「帮我看派出的一个子任务为什么慢」就会被当成子任务分析，回复里连修改建议块都没了
  if (!call.step && ctx.first && ctx.prompt.includes(HELPER_SCOPE_MARK))
    out = {
      tools: [{ kind: 'read', label: '子任务记录.md', detail: '' }],
      changes: [],
      text: '这个子任务花了 **2 分 0 秒**，其中大部分时间花在反复搜同一个符号上，做的事和它的角色设定一致。\n\n### 1. 耗时\n\n- **搜代码 3 次**（`cart`、`CartBadge`、`cart:changed`）花了 1 分 10 秒，第一次搜的命中就在结果里，后两次是重复劳动。\n- 读文件 2 次、命令 0 次，总共不到 10 秒：**时间不在执行上，在找东西上**。\n- 没有等用户、没有等模型的长间隔。\n\n### 2. 是否符合角色\n\n- 角色设定要求「只完成派给它的事、完成后简要总结」，它只读了代码、没有改文件，**符合**。\n- 派给它的要求里写了「找出可疑的地方」，它给了文件和结论，没有漏。\n\n### 3. 优化空间\n\n- 要求里直接给文件路径：`派它时写「看 web/src/components/CartBadge.tsx 的订阅逻辑」`，能省掉 3 次搜索。\n- 结论里直接要求「贴出相关代码行」，回交的结果就不用再回去读一遍。\n\n### 4. 面板框架\n\n- 没有发现问题：耗时、等待和它自己的对话过程都对得上。',
    }
  // AI 分析执行记录：回复后面带上修改建议，演示里也能看到差异和应用
  if (!call.step && ctx.first && ctx.prompt.includes('```' + EVOLUTION_LANG))
    out = {
      tools: [{ kind: 'read', label: '执行记录.md', detail: '' }],
      changes: [],
      text: `这次执行整体完成了需求，但前两个节点的要求比较笼统，Agent 花了不少时间确认范围；验收一次通过，**缓存命中率偏低**。\n\n### 1. 结果质量\n\n- 交付内容覆盖了需求的主要点，遗留的文案问题在总结里提到了。\n\n### 2. 工作流\n\n- 节点要求写得笼统，**分析需求** 一步反复确认范围，建议写得更具体。\n- 不需要深度推理的节点可以降到中档。\n\n### 3. Agent\n\n- 角色设定和节点要求有部分重复，可以精简。\n\n### 4. 面板框架\n\n- 见下面的发现。\n\n### 5. 交付的代码\n\n- **商品卡片** 在价格为空时会报错，见下面的发现。\n\n${demoEvolution(ctx.prompt)}`,
    }
  // AI 排查（报错交给 AI、内存体检）：回复末尾带上结构化结论块，演示里右栏的结论、证据、修复页签也能看
  if (!call.step && ctx.first && ctx.prompt.includes('```' + DIAGNOSIS_LANG)) {
    const memory = ctx.prompt.includes('内存')
    const d = demoDiagnosis(memory)
    out = {
      tools: [
        { kind: 'read', label: d.files[0] ?? '', detail: '' },
        { kind: 'search', label: memory ? 'memory' : 'toFixed', detail: '' },
      ],
      changes: [],
      text: `${memory ? '看完了' : '原因找到了'}：**${d.rootCause.title}**。${d.rootCause.detail}\n\n修复方案和证据在右边，可以直接发回原来的对话去修。\n\n\`\`\`${DIAGNOSIS_LANG}\n${JSON.stringify(d, null, 2)}\n\`\`\``,
    }
  }
  // AI 评审项目教训：回复后面带上评审块，演示里也能逐条应用（条目 id 对的是演示项目「网上商城」的教训）
  if (!call.step && ctx.first && ctx.prompt.includes('```' + LESSON_REVIEW_LANG))
    out = {
      tools: [
        { kind: 'read', label: '项目教训.md', detail: '' },
        { kind: 'search', label: 'legacy-cart', detail: '' },
      ],
      changes: [],
      text: `5 条教训里 3 条写得清楚、和现在的代码对得上，保留。\n\n- **购物车旧接口那条已经过期**：\`src/legacy-cart/\` 目录已经删掉，代码里也搜不到 \`cartV1\`。\n- **mock 那条能写得更好**：现在类型从 \`src/api/schema.ts\` 生成，规则应该指向生成脚本。\n\n\`\`\`${LESSON_REVIEW_LANG}\n${JSON.stringify(
        {
          summary: '5 条里 1 条已过期建议删除，1 条可以写得更具体，其余保留。',
          items: [
            {
              id: 'demo-lesson-5',
              action: 'delete',
              problems: ['outdated'],
              why: 'src/legacy-cart/ 已经删掉，代码里搜不到 cartV1，这条不再适用。',
            },
            {
              id: 'demo-lesson-3',
              action: 'rewrite',
              problems: ['optimize'],
              why: '类型现在由 scripts/gen-api.ts 从 src/api/schema.ts 生成，手改 types.ts 会被覆盖。',
              title: '改接口字段先改 src/api/schema.ts，再跑 npm run gen:api，mock 一起改',
              rule: 'types.ts 是生成的，不手改；schema 改完跑 npm run gen:api，mock/ 下对应的 JSON 同步改，否则本地开发和 e2e 用的还是旧结构。',
            },
          ],
        },
        null,
        2,
      )}\n\`\`\``,
    }
  // AI 初始化项目（项目对话里做）：回复末尾带上初始化结果的 JSON，演示里对话右侧的设置应用面板也能看到推荐
  if (!call.step && ctx.first && task.analysis?.kind === 'init')
    out = {
      tools: [
        { kind: 'read', label: 'package.json', detail: '' },
        { kind: 'edit', label: 'AGENTS.md', detail: '' },
      ],
      changes: [],
      text: `读完了项目：前端是 Vite + React，测试用 Vitest 和 Playwright。补全了 AGENTS.md，建好了文档入口和模块地图，推荐的设置在下面。\n\n\`\`\`json\n${JSON.stringify(
        {
          name: '商城前台',
          description: '网上商城的前台页面：商品列表、详情、购物车和下单',
          type: 'general',
          reasons: { steps: 'package.json 里有 lint、test 和 e2e 三个脚本' },
          docRoot: 'docs',
          files: [
            { path: 'AGENTS.md', action: 'updated', summary: '补上常用命令和文档地图' },
            { path: 'docs/README.md', action: 'created', summary: '文档入口' },
            { path: 'docs/MODULE-MAP.md', action: 'created', summary: '模块地图：页面、购物车、接口' },
          ],
          steps: [
            { name: '代码检查', command: 'npm run lint', env: 'auto', quick: true },
            { name: '单元测试', command: 'npm test', env: 'auto', quick: true },
            { name: '端到端测试', command: 'npm run e2e', env: 'auto' },
          ],
          workflows: [],
          settings: {
            eol: { value: 'lf', reason: '.editorconfig 里写的是 lf' },
            searchExclude: { value: ['coverage'], reason: '测试覆盖率报告不用搜' },
          },
        },
        null,
        2,
      )}\n\`\`\``,
    }
  // 「默认」工作流：结果后面带上推荐块（从说明里附的工作流挑前两个），演示里也能看到推荐的下一步
  if (call.step && ctx.workflow && isDefaultWorkflow(ctx.workflow.id))
    out = { ...out, text: `${out.text}\n\n${demoNext(ctx.workflow.document, task)}` }
  // 验收和带条件连线的节点用 submit_verdict 交结论（面板只认工具，见 shared/submitted.ts）：演示里照着调用。
  // 验收第 1 轮不通过、之后通过（和 reviewOutput 的文字一致）；分支一律通过
  if ((call.reviewing || call.deciding) && call.orch?.submitVerdict)
    call.orch.submitVerdict(
      call.reviewing && call.step?.round === 1
        ? { verdict: 'fail', blockers: [{ id: 'R1', text: '重复提交时没有给出提示', must: true }] }
        : { verdict: 'pass' },
    )
  // 子任务用 submit_result 交结果（面板只认工具，见 helper-summary.ts）：演示里照着调用
  if (call.step?.slot === 'sub' && call.orch?.submitResult)
    call.orch.submitResult({ state: 'done', summary: `${call.step.title}：完成。`, left: '' })
  const ok = await speak(ctx, call.agentId, call.step?.id ?? '', out)
  if (ok && !call.step) task.todos = (task.todos ?? []).map((t) => ({ ...t, status: 'done' as const }))
  return ok ? { ok: true, text: out.text } : { ok: false, stopped: true, error: '已停止' }
}

function demoNext(document: string, task: Task) {
  const origin = task.messages.find((m) => m.role === 'user')?.text ?? ''
  const picks = [...document.matchAll(/^- id: (\S+?)｜([^：（\n]+)/gm)].slice(0, 2)
  const recs = picks.map(([, id, name]) => ({
    id,
    reason: `「${name}」适合接着把这件事做完`,
    prompt: `按上面的分析结果继续处理：${origin.slice(0, 200)}`,
  }))
  return '```next-workflows\n' + JSON.stringify(recs, null, 2) + '\n```'
}

/** 演示 /createtool：Agent 写好草稿、试跑过，弹出保存弹窗；用户点完返回 true，停止了返回 false */
async function demoSaveTool(ctx: RunContext, call: AgentCall): Promise<boolean> {
  const task = ctx.task
  const id = ctx.newId()
  ;(task.requests ??= []).push({
    id,
    step: '',
    agentId: call.agentId,
    kind: 'tool',
    purpose: 'custom-tool',
    title: '保存工具「打包资源」',
    detail: '按 docs/打包说明.md 和 tools/pack.py 总结（在线演示，不会真的保存到磁盘）',
    options: [],
    customTool: {
      draft: {
        id: 'pack-assets',
        name: '打包资源',
        summary: '把 Content 下的资源打成 pak，输出到 Build/Paks',
        useWhen: '要出测试包、或者改了资源要给 QA 时',
        run: { command: 'python tools/pack.py --platform {{platform}}', cwd: '.', timeoutSec: 900 },
        params: [{ name: 'platform', label: '平台', type: 'enum', options: ['Win64', 'Android'], default: 'Win64' }],
        effect: 'write',
        writes: ['Build/Paks/**'],
        sources: ['docs/打包说明.md', 'tools/pack.py'],
      },
      dups: [],
      test: { ok: true, text: 'python tools/pack.py --platform Win64', dryRun: true },
      inProject: true,
      problems: [],
    },
    at: new Date().toISOString(),
  })
  ctx.changed(true)
  while (task.requests.some((r) => r.id === id)) {
    if (ctx.stopped()) {
      task.requests = task.requests.filter((r) => r.id !== id)
      return false
    }
    await new Promise((r) => setTimeout(r, 300))
  }
  return true
}

/** 在线演示里用户对「完成后等我确认」的回答：请求 id → 决定（演示后端回答请求时写进来） */
export const simAnswers = new Map<string, { allow: boolean; answer?: string; ask?: boolean; picks?: Picks }>() // 模块状态：会话，跟着进程或连接一起没

/** 执行一轮（模拟） */
export async function runTurn(ctx: RunContext) {
  const host = {
    task: ctx.task,
    agents: ctx.agents,
    workflows: ctx.workflows,
    workflow: ctx.workflow,
    prompt: ctx.prompt,
    resume: ctx.resume,
    changed: ctx.changed,
    newId: ctx.newId,
    runAgent: (call: AgentCall) => fakeAgent(ctx, call),
    confirm: async (step: TaskStep, text: string) => {
      const id = ctx.newId()
      ;(ctx.task.requests ??= []).push({
        id,
        step: step.id,
        agentId: step.agentId,
        kind: 'confirm' as const,
        title: `「${step.title}」完成了，看一下结果再继续`,
        detail: text.length > 40000 ? text.slice(0, 40000) + '…' : text,
        ...(step.submitted?.reports?.length && { reports: step.submitted.reports }),
        options: [],
        at: new Date().toISOString(),
      })
      ctx.changed(true)
      while (ctx.task.requests.some((r) => r.id === id)) {
        if (ctx.stopped()) {
          ctx.task.requests = ctx.task.requests.filter((r) => r.id !== id)
          return null
        }
        await new Promise((r) => setTimeout(r, 300))
      }
      const a = simAnswers.get(id) ?? { allow: true }
      simAnswers.delete(id)
      return a
    },
  }
  if (ctx.first) system(host, '模拟执行：还没有真正调用 Agent，下面是示例输出，用来预览任务的执行过程。')
  ctx.task.working = true
  try {
    await runEngineTurn(host)
  } finally {
    ctx.task.working = false
    // 和真实 CLI 一样，完成一轮才记完成时间
    if (ctx.task.status === 'done' && !ctx.stopped()) ctx.task.turnDoneAt = new Date().toISOString()
  }
}

/** 演示的「待你决定」：一个节点只记一次，两个问题带选项 */
function demoFlowAsk(task: Task, step: string, agentId: string, id: string) {
  if (task.messages.some((m) => m.flowAsk && m.step === step)) return
  const at = new Date().toISOString()
  task.messages.push(
    withFlowAsk(
      { id, role: 'system', agentId, step, text: '', tools: [], at },
      {
        title: '',
        detail: '',
        questions: [
          {
            question: '碰杯 NPC 的 Actor 体系采用哪种取舍？',
            options: [
              { label: '继承现有 NPC 基类（推荐）', description: '改动小，沿用已有的交互和存档' },
              { label: '新建独立 Actor', description: '结构更干净，但要补 3C 侧接口' },
            ],
          },
          {
            question: '3C 侧需要补的接口，本次按哪个范围定？',
            options: [{ label: '只补这次用到的' }, { label: '按完整交互补齐' }],
          },
        ],
      },
    ),
  )
}
