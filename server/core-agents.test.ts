import { test } from 'node:test'
import { SENT_NOTE } from '../shared/orchestra/route.ts'
import { readFileSync } from 'node:fs'
import assert from 'node:assert/strict'
import { AgentInput, type Agent, type Category, type Tag } from '../shared/schema.ts'
import { REVIEW_READ_BUDGET, REVIEW_SOFT_LIMIT_MIN } from '../shared/review/limits.ts'
import {
  BUILTIN_AGENTS,
  CODING_TEXT,
  DESIGN_BRIEF_TEXT,
  IMPL_PLAN_TEXT,
  SELF_CHECK_TEXT,
} from '../shared/builtin/agents.ts'
import { isTestAgent } from '../shared/test-steps.ts'
import {
  BUG_ANALYSIS_TEXT,
  BUG_FULL_TEXT,
  BUG_REPORT_TEXT,
  BUG_SIMPLE_TEXT,
  LOG_TIMELINE_TEXT,
} from '../shared/builtin/bug-method.ts'
import { TURN_PROGRESS_RULES } from '../shared/turn-rules.ts'
import { renderTemplate, resolveParams } from '../shared/agents/role.ts'
import { ensureProjectAgents, upgradeBuiltinAgents } from '../shared/builtin/install.ts'
import {
  CORE_AGENTS,
  coreDefinition,
  findCore,
  isCoreAgent,
  isHelperAgent,
  listableAgents,
  syncCore,
  withProjectParams,
} from '../shared/builtin/core.ts'

/** 内存里的集合，模拟服务端的 agents / categories / tags */
function memory() {
  const agents: Agent[] = []
  const categories: Category[] = []
  const tags: Tag[] = []
  let n = 0
  const id = () => `id${++n}`
  const at = new Date(0).toISOString()
  return {
    agents,
    state: () => ({ agents: [...agents], categories: [...categories], tags: [...tags], workflows: [] as never[] }),
    ops: {
      async createAgent(input: AgentInput) {
        const a = { ...AgentInput.parse(input), id: id(), createdAt: at, updatedAt: at }
        agents.push(a)
        return a
      },
      async createCategory(name: string, scope: 'agent' | 'workflow') {
        const c = { id: id(), name, scope, createdAt: at, updatedAt: at }
        categories.push(c)
        return c
      },
      async createTag(input: { name: string }) {
        const x = {
          id: id(),
          name: input.name,
          color: 'violet' as const,
          description: '',
          createdAt: at,
          updatedAt: at,
        }
        tags.push(x)
        return x
      },
      async createWorkflow(): Promise<never> {
        throw new Error('不该建工作流')
      },
      async updateAgent(aid: string, input: AgentInput) {
        const i = agents.findIndex((a) => a.id === aid)
        agents[i] = { ...agents[i], ...AgentInput.parse(input) }
        return agents[i]
      },
    },
  }
}

test('必备角色：启动时八个都装好，重复启动不再改', async () => {
  const m = memory()
  const r = await ensureProjectAgents(m.state(), m.ops)
  for (const c of CORE_AGENTS) assert.ok(findCore(m.agents, c.key), `缺 ${c.key}`)
  assert.ok(r.created.length >= 7)
  const again = await ensureProjectAgents(m.state(), m.ops)
  assert.equal(again.created.length, 0)
  assert.equal(again.synced.length, 0, '没有变化时不写盘')
})

test('必备角色：「评审」也是必备，老项目里的普通副本升级后进必备分类、参数取值不丢', async () => {
  const m = memory()
  // 老项目：评审是随工作流装进来的普通副本，放在「通用」分类里
  const old = await m.ops.createAgent({
    mounts: [],
    ...coreDefinition('reviewer').agent,
    categoryId: 'c-generic',
    includes: [],
    tags: [],
    origin: 'builtin:reviewer',
    params: coreDefinition('reviewer').agent.params.map((p) =>
      p.key === 'target' ? { ...p, default: '方案或结论' } : p,
    ),
  })
  const r = await ensureProjectAgents(m.state(), m.ops)
  const now = findCore(m.agents, 'reviewer')!
  assert.equal(now.id, old.id, '不新建，直接升级已有的那个')
  assert.ok(
    r.synced.some((x) => x.origin === 'builtin:reviewer'),
    '评审这次被同步：分类换掉、参数取值保留',
  )
  const coreCat = m.state().categories.find((c) => c.name === '必备')!
  assert.equal(now.categoryId, coreCat.id, '分类换成必备')
  assert.equal(now.common, true, '别的角色能按名字派它')
  assert.ok(isCoreAgent(now), '来源还是 builtin:reviewer，删不掉')
  assert.equal(now.params.find((p) => p.key === 'target')?.default, '方案或结论', '用户填的参数值保留')
})

test('通用约束：说明和工具调用写在同一条回复里，不单独发阶段说明', () => {
  const rules = BUILTIN_AGENTS.find((a) => a.key === 'rules')!.agent.instructions
  // 没有工具调用的回复会结束这一轮：要求「先报告阶段结果再继续」时模型说了要做却停下（用户 2026-11-02 报）
  assert.ok(rules.includes(TURN_PROGRESS_RULES))
  assert.match(rules, /要说明就和工具调用写在同一条回复里/)
  assert.match(rules, /模型没有返回思考内容时不要编造内部思考/)
  assert.doesNotMatch(rules, /报告阶段结果|一整轮只剩工具调用/)
})

test('通用约束：等待要有死的数字上限，超时判阻塞，不靠轮询耗时间', () => {
  const rules = BUILTIN_AGENTS.find((a) => a.key === 'rules')!.agent.instructions
  // 只写「不要轮询」拦不住：实际发生过连发 sleep 90/100/120/150/180 共 640 秒
  assert.match(rules, /单次不超过 30 秒/)
  assert.match(rules, /同一件事累计不超过 2 分钟/)
  assert.match(rules, /超过 2 分钟没有新进展就判定阻塞/)
  assert.match(rules, /不要自己写 `sleep` 循环轮询/)
  // 自己验证过的结论不要再等子任务重复验证（那次空等 307 秒就属于这类）
  assert.match(rules, /已经自己验证过结论时，不要再等子任务重复验证/)
  // 2026-10-31 AI 分析：协调器把 send_to_conversation 的「已交给」当成子对话已接手，直接汇报给用户
  assert.match(rules, /工具回「成功」只说明请求被接下，不等于已经生效/)
  assert.match(rules, /异步的等推回的结果，同步的回读一次/)
  assert.match(rules, /不为此轮询/)
})

test('通用约束：已授权的操作照做；统筹不再另立一份授权规则', () => {
  const rules = BUILTIN_AGENTS.find((a) => a.key === 'rules')!.agent.instructions
  assert.match(rules, /用户已经明确授权的操作照授权的做/)
  assert.match(rules, /不要自行换成更保守的做法（改走 PR、只提交不推送）/)
  const orch = BUILTIN_AGENTS.find((a) => a.key === 'orchestrator')!.agent.instructions
  assert.doesNotMatch(orch, /推送、PR、submit 要用户明确授权/, '授权规则只在通用约束里写一份')
  // 「版本控制」正文父对话就地用、子对话、子任务、节点都会读到，模板分不出调用者：推送规则只引用 engine 按调用者给的
  // 「授权情况」，任何工作区 × 提交方式下都不留无条件的推送 / submit 禁令（它会和父对话授权段打架）
  const vcs = BUILTIN_AGENTS.find((a) => a.key === 'vcs')!.agent
  for (const ws of ['git', 'p4', 'svn', '自动'])
    for (const commit of ['本地提交', '只检查']) {
      const text = renderTemplate(vcs.instructions, resolveParams(vcs.params, { vcs: ws, commit }).values)
      assert.match(text, /只看提示词里「授权情况」那段/, `${ws} / ${commit}`)
      assert.doesNotMatch(
        text,
        /不 ?push|不 ?submit|你不合、不推|svn commit[^。]*不做|自己就地用这个能力时/,
        `${ws} / ${commit}`,
      )
    }
})

test('派单纪律：事务性动作合并派一次、标题与正文各写各的范围、交回后的说法由返回自带', () => {
  // 一次运行里 7 个节点标题全是同一句、正文是复制粘贴的同一段：每个子任务都要从零探项目结构
  const orch = BUILTIN_AGENTS.find((a) => a.key === 'orchestrator')!.agent.instructions
  assert.match(orch, /## 派单的粒度/)
  assert.match(orch, /事务性小动作攒到一起/, '删临时文件、提交几个文件不需要各开一次会话')
  // 2026-10-31 AI 分析：协调器交回后四次误判（还在跑 / working=false / 状态仍是 done / 已交给）。
  // 怎么读返回值不再写在设定里（ADR 0048）：send_to_conversation 送到后的返回自己带上这句（SENT_NOTE）
  assert.doesNotMatch(orch, /## 交回子对话之后怎么确认它接到了/)
  assert.match(SENT_NOTE, /给用户只说「已交回，等它的结果」/)
  assert.match(SENT_NOTE, /不要拿 busy、「已完成」这类状态去猜/)
  assert.match(SENT_NOTE, /lastActivityAt 是否比交回的时间新/)
  // 角色分层后协调器能就地做护栏内的微改动：小动作要么自己做完、要么攒成一次派单，不一个动作开一个子对话
  assert.match(orch, /够得上就地微改动的就自己做/, '微改动就地做，不为它开子对话')
  assert.match(orch, /Bug 不走就地微改动/, '就地改动不是父对话自己排查修 Bug 的口子')
  assert.match(orch, /合并只限同类角色能做的动作/, '提交这一类仍交给负责版本管理的角色')
  // 纯执行类子任务的档位由面板按被派角色的默认档走，不再要协调器自己写 tier（ADR 0048）
  assert.doesNotMatch(orch, /tier: "low"/)
  assert.match(orch, /同一批派单里不能出现两个相同的标题/)
  assert.match(orch, /message \/ instructions 各写各的范围/)
  assert.match(
    orch,
    /把子对话已经查实的根因、修复内容和验证证据逐条摘进 message（用 spawn_agents 派时写进 instructions/,
    '文档角色不该为了找依据重做一遍排查',
  )
})

test('调研、评审：说明压成一句话、同一批工具一起发出，与全局约束一致', () => {
  const role = (key: string) => BUILTIN_AGENTS.find((a) => a.key === key)!.agent.instructions
  // 全局约束那条要留：它防的是「只回一句我先看一下就结束回合」
  assert.match(role('rules'), /不要只回一句「我先看一下」「我先读取…」就结束回合/)
  // 调研不能一条进度一个回合：说明压成一句话、和这批工具写在同一条回复里
  assert.match(role('explorer'), /要说明就压成一句话/)
  assert.match(role('explorer'), /和这批工具调用写在同一条回复里/)
  assert.match(role('explorer'), /同一批工具一起发出去/)
  assert.match(role('explorer'), /不要只回一句「我先读取…」就结束回合/)
  // 临时文件跟「截图和临时文件放哪」（server/task-files.ts）走对话目录，不写死盘符或项目里的临时目录
  assert.match(role('explorer'), /把临时脚本和数据写进对话目录（见「截图和临时文件放哪」/)
  assert.match(role('uiqa'), /没有约定就放对话目录的 screenshots\//)
  for (const b of BUILTIN_AGENTS) assert.doesNotMatch(b.agent.instructions, /C:\/tmp|项目根的 \.tmp\//, b.key)
  assert.doesNotMatch(role('reviewer'), /过程里不要逐条播报/)
  assert.match(role('reviewer'), /不要为一句「我先读一下」单独占一轮/)
})

test('Bug：统筹只定位到模块，执行和开发从模块逐层定位，找到就停', () => {
  const role = (key: string) => BUILTIN_AGENTS.find((a) => a.key === key)!.agent.instructions
  // 只写「找到根因」时 Agent 会一路挖到底层：起点、往下一层的条件、停止和深度上限都要写成能照做的规则
  assert.match(BUG_FULL_TEXT, /用户点名的模块或部分 → 父对话交来的模块/)
  assert.match(BUG_FULL_TEXT, /这一层排除了才往下一层/)
  assert.match(BUG_FULL_TEXT, /不再往更底层找「更根本」的问题/)
  assert.match(BUG_FULL_TEXT, /不改代码去猜：能自己复现的.*先复现.*加临时日志/)
  assert.match(BUG_FULL_TEXT, /下到第三层还没找到/)
  // 用户要求：先模块文档 → 模块代码 → 调用栈，最后才看日志；日志要先在代码里找到出处；
  // 结论要三环证据链，推不通就复现或加日志等用户，不猜；摸清的模块回写文档
  assert.match(BUG_FULL_TEXT, /模块文档 → 模块代码 → 调用栈 → 日志（不能跳）/)
  assert.match(BUG_FULL_TEXT, /先拿它的原文在代码里搜到打印它的位置/)
  assert.match(BUG_FULL_TEXT, /现象 ← 日志原文.*← 代码 path:line/)
  assert.match(BUG_FULL_TEXT, /先写成日志计划交给用户.*用户同意后再加、请用户复现/)
  assert.match(BUG_FULL_TEXT, /交给「文档」写进 `modules\/<模块>\/README\.md`/)
  const analyzer = role('analyzer')
  assert.match(analyzer, /## 排查报错和日志：先代码后日志/)
  assert.ok(analyzer.includes(BUG_ANALYSIS_TEXT))
  assert.match(analyzer, /先拿原文在代码里搜到打印它的位置/)
  assert.match(analyzer, /单列一条「补模块文档」/)

  const orch = role('orchestrator')
  assert.match(orch, /## Bug 怎么交/)
  assert.match(orch, /不去读实现找具体是哪一行/)
  assert.match(orch, /不要为同一个 Bug 开几个子对话同时找/)
  assert.match(orch, /原文整段附进 message/)
  assert.match(orch, /调用栈、证据链（日志原文或测试输出 \+ path:line）、验证结果。缺了就交回让它补/)
  // 子对话要用户复现、给日志时由子对话自己发：统筹替它发 request_user_action，「等你操作」卡挂在父对话里、
  // 交回的结果也回不到子对话（用户 2026-11-10 报「这个弹窗怎么跑到父对话中来了」）
  assert.ok(!orch.includes('原样转给用户'))
  assert.match(orch, /不由你转给用户、你也不自己发 request_user_action/)
  assert.match(orch, /不替它发 request_user_action，交回时告诉它自己发/)

  // ADR 0046：平时的角色设定只带简易版，完整流程只在用户报的 Bug 里由面板注入，不让每个对话都背着它
  const worker = role('worker')
  assert.ok(renderTemplate(worker, {}).includes(BUG_SIMPLE_TEXT))
  assert.ok(!renderTemplate(worker, {}).includes(BUG_FULL_TEXT))
  assert.match(renderTemplate(worker, {}), /面板会另给「完整查找流程」/)
  // 「Bug 修复」工作流下线、执行角色不启动工作流（ADR 0044）
  assert.doesNotMatch(worker, /start_plan|总是按工作流/)

  const dev = role('developer')
  assert.ok(renderTemplate(dev, { task: '修 Bug' }).includes(BUG_SIMPLE_TEXT), '工作流里修的是流程中发现的问题：简易版')
  assert.ok(!renderTemplate(dev, { task: '实现' }).includes(BUG_SIMPLE_TEXT))
  assert.ok(
    !renderTemplate(dev, { task: '性能问题' }).includes(BUG_SIMPLE_TEXT),
    '性能问题按基线走，不套 Bug 的逐层定位',
  )

  // 2026-10-29 加强（ADR 0030）：读代码之前先钉住现象、复现一次，回归先看最近改动；
  // 修复要有改前失败、改后通过的测试，修根因不修症状，再查同类隐患；协调器派 Bug 按现象卡写、交回时核对回归测试
  assert.match(BUG_FULL_TEXT, /### 1\. 立案：钉住现象，再去读代码/)
  assert.match(BUG_FULL_TEXT, /复现一次抵得上读一小时代码/)
  assert.match(BUG_FULL_TEXT, /#### 变更时间线/)
  assert.match(BUG_FULL_TEXT, /差异法/)
  assert.match(BUG_FULL_TEXT, /先有能复现的失败测试（改前失败、改后通过）/)
  assert.match(
    BUG_FULL_TEXT,
    /把报错 try\/catch 掉、加判空绕过、加重试、在原逻辑外面再兜底一层.*让它「不报了」都不算修/,
  )
  // 2026-10-31：叠加兜底（再扫一遍、多一条降级分支）也算修症状，协调器交回核对时同样退回
  assert.match(orch, /在原逻辑外面再兜底一层.*交回让它说明为什么这是根因，说不清就退回/)
  assert.match(BUG_FULL_TEXT, /同类隐患/)
  // 用户 2026-10-31：日志只看本次问题的时间段（对比实验除外、要标来源），排事件时间线，涉及状态必须排状态流转时间线；
  // 维护排查记录（事实 / 已排除 / 待验证），排除过的不重查，避免返工
  for (const text of [BUG_FULL_TEXT, BUG_ANALYSIS_TEXT, analyzer]) {
    assert.ok(text.includes(LOG_TIMELINE_TEXT), '执行、开发和分析共用看日志的方法')
  }
  assert.match(LOG_TIMELINE_TEXT, /先定这次问题的时间段，只分析这一段/)
  assert.match(LOG_TIMELINE_TEXT, /这一段以外的日志.*不进分析/)
  assert.match(LOG_TIMELINE_TEXT, /对比实验例外/)
  assert.match(LOG_TIMELINE_TEXT, /排事件时间线/)
  assert.match(LOG_TIMELINE_TEXT, /涉及状态的一定要梳理状态流转时间线/)
  assert.match(BUG_FULL_TEXT, /### 排查记录：不重复返工/)
  assert.match(BUG_FULL_TEXT, /排除过的不再重查，试过的修法不再重试/)
  assert.match(BUG_FULL_TEXT, /先确认跑的是这次的代码和配置/)
  assert.match(orch, /写清这段日志对应的时间段/)
  assert.match(orch, /Bug 派单的「现象」按现象卡写/)
  assert.match(orch, /修复能写自动化测试却没有「改前失败、改后通过」的回归用例，也交回补/)
})

test('评审：仍是必备角色，收尾时要按代码改动给分级意见和验收结论', () => {
  assert.ok(
    CORE_AGENTS.some((c) => c.key === 'reviewer'),
    '评审在必备角色里',
  )
  const def = coreDefinition('reviewer')
  assert.equal(def.category, '必备')
  assert.equal(def.agent.common, true, '别的角色能按名字派它')
  const code = renderTemplate(def.agent.instructions, { target: '代码改动' })
  // 用户 2026-10-24：意见分高级、中级、低级、建议四级；高级判不通过，高级和中级要执行角色逐条处置
  for (const s of [
    '🔴 高级（必须改）',
    '🟠 中级（应该改）',
    '🟡 低级（可以改）',
    '💡 建议',
    // ADR 0041 第 16 节：结论只认 submit_verdict 工具调用，高级和中级作为 must 意见交
    'submit_verdict',
    'must 写 true',
    '需要先定的口径',
  ])
    assert.ok(code.includes(s), `评审（代码改动）要写明「${s}」`)
  assert.match(code, /有高级就判不通过/)
  assert.match(code, /有高级时必须写 "fail"/)
  assert.doesNotMatch(code, /验收结论：通过|Verdict: pass|必须处置：/, '不再要求写供面板识别的结论行')
  assert.match(code, /只看面板附的增量和上一轮每条意见的处置/)
  // 参照 Claude Code 的代码审查：先找候选、再逐条复核，每条写失败场景，推不出的不报
  assert.match(code, /第一遍找候选问题/)
  assert.match(code, /第二遍逐条复核候选/)
  assert.match(code, /失败场景：具体输入或状态 → 错误结果/)
  // 用户 2026-10-24：评审只做代码层面的审查，不跑测试、不搭测试环境、不写测试代码
  assert.match(code, /只做代码层面的审查：不跑测试/, '评审只看代码')
  assert.match(code, /不写临时的测试或复现脚本/, '评审不写测试脚本')
  assert.match(code, /同一回合一起读/, '评审合并读取，少来回')
  assert.match(code, /面板取好的文件列表和差异/, '用面板附的改动')
  // 用户 2026-10-25（ADR 0013）：评审只评改动的代码，材料由对话整理成交接单，有读代码次数和时限
  assert.match(code, /没改的代码不评/, '评审边界：没改的代码不评')
  assert.match(code, /以 \+ \/ - 开头的行/, '只评改动的行')
  assert.match(code, /不读 `MODULE-MAP\.md`、模块文档、`bugs\.md`，不全局搜索，不通读文件/, '不自己去项目里找')
  assert.match(code, new RegExp(`最多 ${REVIEW_READ_BUDGET} 次`), '读代码有次数上限')
  assert.match(code, new RegExp(`${REVIEW_SOFT_LIMIT_MIN} 分钟内交卷`), '有时限')
  assert.match(code, /评审交接单/, '用对话交来的交接单')
  assert.doesNotMatch(code, /以提示里「文档根」一段为准）的 `MODULE-MAP\.md`/, '评审代码不走模块定位')
  // ADR 0030：按改动类型过清单，修 Bug 的改动多看根因 / 症状和回归测试
  assert.match(code, /修的是根因还是症状/)
  assert.match(code, /有没有能拦住它的回归测试/)
  // 参数被改成「方案或结论」时也要给结论：否则收尾门禁（shared/review/gate.ts）会一直拦着合不回去
  const plan = renderTemplate(def.agent.instructions, { target: '方案或结论' })
  assert.ok(plan.includes('submit_verdict'), '评审（方案或结论）同样要用 submit_verdict 交结论')
})

test('执行角色：评审写进计划单独成步，收尾顺序是改完→快速检查→评审→按意见改→完整测试→submit_merge', () => {
  const worker = renderTemplate(BUILTIN_AGENTS.find((a) => a.key === 'worker')!.agent.instructions, { mode: '自动' })
  const at = worker.indexOf('## 收尾前评审（计划里的独立步骤）')
  assert.ok(at > 0, '有「收尾前评审」一节')
  const section = worker.slice(at, worker.indexOf('\n## ', at + 1))
  assert.match(section, /快速检查/, '先跑快速检查')
  assert.match(
    section,
    /单独一条主步骤（标题写清是评审，例如「评审本次改动」），并标 review: true/,
    '评审要单独写进计划并标 review',
  )
  assert.match(section, /派的时候把计划里那一步标成等待中/, '派评审时计划里那一步标等待中')
  // ADR 0009：评审只出意见，执行角色逐条核实再处置；不能再写「不要自己把 🛑 判成不重要」
  assert.doesNotMatch(section, /不要自己把 🛑 判成不重要/, '不能要求照单全收')
  assert.match(section, /采不采纳由你核实之后决定/, '采不采纳由执行角色定')
  // 用户 2026-10-24：评审只看代码、结论不一定准，每条要改的意见当前对话都要重新评估真假、级别和改法再动手
  assert.match(section, /凡是要你改代码的意见（任何级别），动手前都先自己评估三件事/)
  assert.match(section, /它给的改法只是参考/)
  assert.match(section, /自己跑一下或复现确认，不靠它的推导下结论/)
  for (const d of ['fix', 'reject', 'defer']) assert.match(section, new RegExp(`- ${d}：`), `处置里有 ${d}`)
  assert.match(section, /resume 接着上一次评审/, '复看接着上一次评审的会话')
  assert.match(section, /面板只附增量/, '复看只给增量')
  assert.match(section, /面板会把这次的改动（文件列表 \+ 每处改动前后几行的差异/, '改动由面板一次附给评审')
  assert.match(section, /带上交接单 review（第一次评审 goal、checks 必填/, '派评审时对话整理交接单')
  assert.match(section, /🔴 高级（必须改，有它评审就交不通过）、🟠 中级/, '四级意见')
  assert.match(section, /最多复看 2 轮/, '复看有上限')
  assert.match(section, /review_triage/, 'submit_merge 带处置')
  assert.match(section, /模块文档/, '收尾前同步模块文档')
  // 评审提速（2026-10-24 那次三轮评审 20 分钟）：通过后不为改变行为的 💭 再评审一轮；交检查命令给评审复用。
  // 局部修复不再免复看（报告 B5）：接着上次的会话只看增量，代价很小，漏掉的是评审后又改出来的错
  assert.match(section, /会改变行为、布局或逻辑的低级和建议都不在这一轮落/, '通过后不为建议再开一轮')
  assert.match(
    section,
    /评审之后又改了代码（按意见修的也算，不管几行）就要复看，没再改就不用再评（git 项目换了新计划也一样）/,
  )
  assert.match(section, /只改了注释、文档或配置值的文件不用复看，在 review_triage 里逐个文件写 skip 和原因/)
  assert.match(section, /checks 写已经跑过的检查「命令 \+ 结果」/, '把跑过的检查交给评审当证据')
  assert.match(section, /submit_merge/, '最后才 submit_merge')
})

test('必备角色：旧版本的副本升级时，也不冲掉用户填的参数值', async () => {
  const m = memory()
  const legacy = { name: '评审员', description: '旧版评审员的简介', instructions: '旧版评审员的设定' }
  // 老项目：副本还是「评审员」那一版的设定，用户改过 target 的取值
  const old = await m.ops.createAgent({
    mounts: [],
    ...coreDefinition('reviewer').agent,
    name: legacy.name,
    description: legacy.description,
    instructions: legacy.instructions,
    categoryId: 'c-generic',
    includes: [],
    tags: [],
    origin: 'builtin:reviewer',
    params: coreDefinition('reviewer').agent.params.map((p) =>
      p.key === 'target' ? { ...p, default: '方案或结论' } : p,
    ),
  })
  // 启动顺序：先按旧指纹升级定义（upgradeBuiltinAgents），再按必备角色同步（ensureProjectAgents）
  await upgradeBuiltinAgents(m.state(), m.ops)
  await ensureProjectAgents(m.state(), m.ops)
  const now = findCore(m.agents, 'reviewer')!
  assert.equal(now.id, old.id)
  assert.equal(now.name, '评审', '设定升级成新的')
  assert.equal(
    now.params.find((p) => p.key === 'target')?.default,
    '方案或结论',
    '升级旧指纹时也要把用户填的参数取值带过去',
  )
})

test('必备角色：改了设定会被同步回内置定义，参数取值和运行配置保留', async () => {
  const m = memory()
  await ensureProjectAgents(m.state(), m.ops)
  const docs = findCore(m.agents, 'docsync')!
  const i = m.agents.indexOf(docs)
  m.agents[i] = {
    ...docs,
    name: '随便改的名字',
    instructions: '被改成了别的角色',
    canDelegate: true,
    enabled: false,
    model: '@high',
    // 「文档根」是下拉：取下拉里的另一项（项目内 docs）验证用户选的值保留
    params: docs.params.map((p) => (p.key === 'docRoot' ? { ...p, default: '项目内 docs' } : p)),
  }
  const r = await ensureProjectAgents(m.state(), m.ops)
  assert.equal(r.synced.length, 1)
  const now = findCore(m.agents, 'docsync')!
  const def = coreDefinition('docsync').agent
  assert.equal(now.name, def.name)
  assert.equal(now.instructions, def.instructions)
  assert.equal(now.canDelegate, false)
  assert.equal(now.enabled, true, '必备角色不能停用')
  assert.equal(now.model, '@high', '模型是运行配置，保留')
  assert.equal(now.params.find((p) => p.key === 'docRoot')?.default, '项目内 docs', '参数取值保留')
})

test('「子任务」是派子任务时的默认角色：不作为可选角色展示，也停用不了、删不掉', async () => {
  const m = memory()
  await ensureProjectAgents(m.state(), m.ops)
  const helper = findCore(m.agents, 'helper')!
  assert.ok(isHelperAgent(helper), '来源是 builtin:helper：引擎靠它给 spawn_agents 兜底')
  // 停用它所有子任务就没有默认角色了：保存时按必备角色强制恢复（server/index.ts 的 PUT /agents/:id 走 syncCore）
  const off = syncCore(AgentInput.parse({ ...helper, enabled: false }), coreDefinition('helper'), {
    categoryId: helper.categoryId,
    includes: helper.includes,
  })
  assert.equal(off.enabled, true)
  // 删除保护：删除接口按 isCoreAgent 拦（server/index.ts 返回 409）
  assert.ok(isCoreAgent(helper))
  // 角色页、内置角色弹窗、选择器列的是 listableAgents：只有它被去掉
  assert.deepEqual(listableAgents(m.agents).filter(isHelperAgent), [])
  assert.equal(listableAgents(m.agents).length, m.agents.length - 1)
})

test('必备角色：不合法的参数值退回内置默认，定义里没有的参数去掉', () => {
  const def = coreDefinition('worker')
  const cur = AgentInput.parse({
    ...def.agent,
    params: [
      { key: 'verify', label: 'x', type: 'select', options: ['乱写'], default: '乱写' },
      { key: 'batch', label: 'x', type: 'select', options: [], default: '中' },
      { key: 'extra', label: 'x', type: 'text', default: '多出来的' },
    ],
    origin: 'builtin:worker',
  })
  const next = syncCore(cur, def, { categoryId: 'c', includes: [] })
  assert.equal(next.params.find((p) => p.key === 'verify')?.default, '自动')
  assert.equal(next.params.find((p) => p.key === 'batch')?.default, '中')
  assert.ok(!next.params.some((p) => p.key === 'extra'))
  assert.ok(isCoreAgent(next))
})

test('项目里给必备角色填的参数当作这个项目里的默认值，别的角色不受影响', async () => {
  const m = memory()
  await ensureProjectAgents(m.state(), m.ops)
  const tester = findCore(m.agents, 'tester')!
  const other = m.agents.find((a) => !isCoreAgent(a) && a.params.length)!
  const out = withProjectParams(m.agents, {
    agentParams: { [tester.id]: { scope: '整体', bogus: 1 }, [other.id]: { [other.params[0].key]: 'x' } },
  })
  assert.equal(out.find((a) => a.id === tester.id)!.params.find((p) => p.key === 'scope')?.default, '整体')
  assert.deepEqual(
    out.find((a) => a.id === other.id),
    other,
  )
})

test('「写 Bug 记录」只在文档角色里定义一次，版本控制角色不再顺手写文档', () => {
  const agents = BUILTIN_AGENTS.map((b) => b.agent)
  const vcs = BUILTIN_AGENTS.find((b) => b.key === 'vcs')!.agent
  // 文档落盘只有一个出口：版本控制角色只做提交 / pending 收尾，不再有「同步文档」「写 Bug 记录」两个开关
  assert.deepEqual(
    vcs.params.map((p) => p.key),
    ['vcs', 'branch', 'merge', 'mergeReview', 'commit'],
  )
  assert.match(vcs.instructions, /不改文档/, '版本控制角色要写清自己不写文档')
  assert.match(vcs.instructions, /派「文档」角色/, '需要写 ADR / 模块文档 / bugs.md 时交给文档角色')
  assert.equal(vcs.instructions.includes('{{#if docs}}') || vcs.instructions.includes('{{#if bug}}'), false)
  const bugParams = BUILTIN_AGENTS.filter((b) => b.agent.params.some((p) => p.key === 'bug')).map((b) => b.key)
  assert.deepEqual(bugParams, ['docsync'], '「写 Bug 记录」只在文档角色上')
  assert.ok(agents.length > 0)
})

test('Bug 记录只记用户报的 Bug，AI 自己写代码、评审发现的问题不写', () => {
  // 用户要求：bug 文档是用户提出的 bug 分析解决后才写的，开发和评审中自己发现并修掉的问题不进 bugs.md
  const docsync = coreDefinition('docsync').agent
  const rendered = renderTemplate(docsync.instructions, { bug: true })
  assert.match(rendered, /用户报的 Bug/)
  assert.match(rendered, /评审或跑测试时发现并当场修掉的问题.*不写进 bugs\.md/)
  assert.match(docsync.params.find((p) => p.key === 'bug')!.description ?? '', /用户报的 Bug/)
  for (const f of ['skills/coding/systematic-debugging/SKILL.md', 'skills/docs/project-documentation/SKILL.md']) {
    assert.match(readFileSync(f, 'utf8'), /Bug 记录只记用户报的 Bug/, f)
  }
  assert.doesNotMatch(
    readFileSync('skills/workflow/openspec/SKILL.md', 'utf8'),
    /发现新的易错点时，先记录到模块 Bug 文档/,
  )
})

test('P4 的 changelist 描述只写一行短句，细节留在文档里', () => {
  // 实际出现过长描述（把根因、函数名、步骤全写进 pending），P4V 列表里根本看不完
  const p4 = readFileSync(new URL('../skills/vcs/project-vcs/p4.md', import.meta.url), 'utf8')
  assert.match(p4, /一行、不超过 25 个字/)
  assert.match(p4, /不写实现细节、函数名、文件列表/)
  assert.match(p4, /正例/)
  assert.match(p4, /反例/)
  const vcs = BUILTIN_AGENTS.find((b) => b.key === 'vcs')!.agent.instructions
  assert.match(vcs, /25 字以内/, '角色提示词和技能口径一致')
  assert.match(vcs, /不写实现细节、函数名和文件列表/)
  const git = readFileSync(new URL('../skills/vcs/project-vcs/git.md', import.meta.url), 'utf8')
  assert.match(git, /标题一行短句/, 'Git 提交说明也别把细节塞进标题')
})

test('交付契约：方案摘要、实现计划、排查报告、自测清单在角色之间串起来（ADR 0030）', () => {
  const role = (key: string) => BUILTIN_AGENTS.find((a) => a.key === key)!.agent.instructions
  // 方案设计交「方案摘要」：验收标准要可执行、标测试层级；开发按它的实现顺序展开，测试验收逐条对照
  for (const s of ['目标 / 非目标', '改动清单', '实现顺序', '验收标准', '风险与回滚', '待确认'])
    assert.ok(DESIGN_BRIEF_TEXT.includes(s), `方案摘要缺「${s}」`)
  assert.match(DESIGN_BRIEF_TEXT, /标测试层级（单测 \/ 集成 \/ 端到端 \/ 界面走查 \/ 手测）/)
  assert.ok(renderTemplate(role('analyst'), { scale: 'bounded' }).includes(DESIGN_BRIEF_TEXT))
  assert.match(role('analyst'), /「功能正常」「体验更好」这类不算/, '验收标准要能执行')
  assert.match(DESIGN_BRIEF_TEXT, /sequenceDiagram[\s\S]*激活条/, '时序图要带激活条（用户 2026-11-25）')
  // 执行接单先复述再写实现计划；开发的「实现」「重构」也先写计划，「修 Bug」不用（它走排查报告）
  const worker = renderTemplate(role('worker'), { mode: '自动' })
  assert.match(worker, /## 接单：先复述，再计划/)
  assert.match(worker, /用 message_parent（question 设为 true）问清再动手/)
  assert.ok(worker.includes(IMPL_PLAN_TEXT))
  assert.ok(worker.includes(SELF_CHECK_TEXT))
  assert.match(IMPL_PLAN_TEXT, /验收标准在实现中途不能偷偷放宽/)
  const dev = role('developer')
  assert.ok(renderTemplate(dev, { task: '实现' }).includes(IMPL_PLAN_TEXT))
  assert.ok(renderTemplate(dev, { task: '重构' }).includes(IMPL_PLAN_TEXT))
  assert.ok(!renderTemplate(dev, { task: '修 Bug' }).includes(IMPL_PLAN_TEXT))
  assert.ok(renderTemplate(dev, { task: '实现' }).includes('方案摘要'), '开发按方案摘要的实现顺序展开')
  for (const task of ['实现', '修 Bug', '性能问题', '重构'])
    assert.ok(renderTemplate(dev, { task }).includes(SELF_CHECK_TEXT), `开发（${task}）交付前自测`)
  assert.match(SELF_CHECK_TEXT, /复现用例改前失败、改后通过的输出都要有/)
  assert.match(SELF_CHECK_TEXT, /`\[排查-…\]` 临时日志/)
  // 排查报告：交回按固定小节，协调器按同一张表核对
  for (const s of [
    '级别与模块',
    '现象',
    '复现',
    '调用栈',
    '时间线',
    '证据链',
    '归因',
    '修复设计',
    '修复',
    '验证',
    '回归与隐患',
    '文档',
  ])
    assert.ok(BUG_REPORT_TEXT.includes(`${s}：`), `排查报告缺「${s}」`)
  assert.ok(BUG_FULL_TEXT.includes(BUG_REPORT_TEXT), 'Bug 方法的交回按排查报告写')
  assert.match(role('orchestrator'), /按「排查报告」的小节核对/)
  assert.match(role('orchestrator'), /派单正文按固定小节写/)
  assert.match(role('analyzer'), /排查部分按「排查报告」的前 8 节组织/)
  // 写代码的硬规则同批加的两条：接口先读定义再写，边界先想再写
  assert.match(CODING_TEXT, /不凭记忆写接口/)
  assert.match(CODING_TEXT, /边界先想再写/)
})

test('测试验收：多了「设计用例」「补测试」两种做法，默认仍是跑验收，仍是唯一的测试角色', () => {
  const def = coreDefinition('tester')
  const task = def.agent.params.find((p) => p.key === 'task')!
  assert.deepEqual(task.options, ['跑验收', '设计用例', '补测试', '清理用例'])
  assert.equal(task.default, '跑验收')
  // 识别测试角色靠 scope / env 两个参数（shared/test-steps.ts 的 isTestAgent），加参数不能动它们
  assert.ok(isTestAgent({ params: def.agent.params }))
  const run = renderTemplate(def.agent.instructions, {
    task: '跑验收',
    scope: '本次改动',
    env: '自动',
    onFail: '只报告',
  })
  assert.match(run, /## 先读项目配置的测试步骤/)
  assert.match(run, /submit_verdict/)
  assert.doesNotMatch(run, /验收结论：通过/)
  assert.doesNotMatch(run, /测试矩阵/)
  const design = renderTemplate(def.agent.instructions, { task: '设计用例' })
  assert.match(design, /## 这次只设计用例：不写代码、不跑整套测试/)
  assert.match(design, /正常路径 → 边界/)
  assert.match(design, /历史 Bug 是最好的回归用例来源/)
  assert.doesNotMatch(design, /## 先读项目配置的测试步骤/, '设计用例不跑项目测试步骤')
  const write = renderTemplate(def.agent.instructions, { task: '补测试' })
  assert.match(write, /只改测试文件和测试夹具，不改产品代码/)
  assert.match(write, /不写永远通过的测试/)
  assert.match(write, /submit_verdict/)
  // ADR 0031：用例总数不设上限，靠「清理用例」定期一批清掉；先列候选等用户确认，只认三类淘汰理由
  const clean = renderTemplate(def.agent.instructions, { task: '清理用例' })
  assert.match(clean, /中间必须停下来等用户确认，不能一口气删完/)
  assert.match(clean, /被测能力已经删了/)
  assert.match(clean, /被更强的用例完全覆盖/)
  assert.match(clean, /用户报过的 Bug 的回归用例/)
  assert.doesNotMatch(clean, /## 先读项目配置的测试步骤/, '清理用例不跑整套验收')
  // 派出的子 Agent 不能问用户（提问开关关着时还会被自动回答成「直接继续」）：交回候选表，确认结果由派它的一方 resume 交回
  assert.match(clean, /派出的子 Agent[^。]*不问用户：交回这张表/)
  assert.match(clean, /自动回答[^。]*同样不删/)
  // 派出的子任务只按 params 渲染做法（不写就是默认的「跑验收」）：派它的角色要写明 params，resume 时贴回确认的行
  const orch = BUILTIN_AGENTS.find((a) => a.key === 'orchestrator')!.agent.instructions
  assert.match(orch, /params 写 \{"task": "清理用例"\}[^\n]*resume[^\n]*逐行贴上用户确认/)
  const worker = BUILTIN_AGENTS.find((a) => a.key === 'worker')!
  assert.match(renderTemplate(worker.agent.instructions, { mode: '自动' }), /params 写 \{"task": "设计用例"\}/)
  const mount = worker.mounts.find((m) => m.key === 'tester')!
  assert.match(mount.rule ?? '', /params 写 \{"task": "设计用例"\} 或 \{"task": "补测试"\}/)
})

test('OpenSpec 前置检查缺 CLI 或指令时自己装好接着走，不报「没有安装」就停', () => {
  // 用户反馈：OpenSpec 工作流启动总因为没装指令报不通过；要求没装就自行安装再继续
  const spec = BUILTIN_AGENTS.find((a) => a.key === 'spec')!.agent
  const pre = renderTemplate(spec.instructions, { stage: '前置检查' })
  assert.match(pre, /npm install -g @fission-ai\/openspec@latest/)
  assert.match(pre, /openspec init --tools <当前 CLI> --no-animation \./)
  assert.match(pre, /不因为「没有安装」判不通过/)
  assert.doesNotMatch(pre, /只读检查/)
  // 其他阶段不带这段
  assert.doesNotMatch(renderTemplate(spec.instructions, { stage: '落规范' }), /npm install -g/)
  const skill = readFileSync('skills/workflow/openspec/SKILL.md', 'utf8')
  assert.doesNotMatch(skill, /缺失则停止并报告/)
  assert.doesNotMatch(skill, /经确认后再 `openspec init`/)
})
