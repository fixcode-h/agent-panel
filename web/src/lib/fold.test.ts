/**
 * 一段回复收尾后折叠起来的过程：统计口径（折叠行上的「查看 1 个文件 · 思考 1 次」）和
 * 一段结束后又从子对话、后台命令来了新内容时的分段。
 * 界面（Messages.tsx 的 FoldedRun / ChatReply）直接用这里的结果，这里测出来的就是界面上的口径。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { TaskMessage, ToolUse } from '@shared/schema'
import { setLang, t } from '@shared/i18n'
import {
  addFoldCut,
  foldCuts,
  foldLayout,
  keptOut,
  markFold,
  replyText,
  segOpenOf,
  splitFolds,
  toggleSegOpen,
  pinnedInFolds,
  type FoldLayout,
} from './fold.ts'
import {
  DEFAULT_DISPLAY_PREFS,
  isReportText,
  listDisplayRules,
  registerDisplayRule,
  type DisplayPrefs,
} from '@shared/display-rules/registry'
import { textForm } from '@shared/display-rules/text-form'
import type { Dispatch } from './fold-dispatch.ts'

/** 第一行折叠条（名字下面那行）写什么、几次失败，留在外面的话是哪几条 */
const foldStats = (msgs: TaskMessage[], open?: (d: Dispatch) => boolean) => {
  const l = foldLayout(msgs, open)
  const first = l.items.find((x) => x.kind === 'fold')
  return {
    shown: shownIds(l),
    parts: first?.kind === 'fold' ? first.parts : [],
    failed: first?.kind === 'fold' ? first.failed : 0,
  }
}
/** 留在外面的 Agent 话（消息 id） */
const shownIds = (l: FoldLayout) => l.items.flatMap((x) => (x.kind === 'agent' && x.msg.text ? [x.msg.id] : []))
/** 整段摆法写成一串：fold(行上写的) / agent:id / kept:id */
const shape = (l: FoldLayout) =>
  l.items.map((x) => (x.kind === 'fold' ? `fold${x.show ? '' : '(隐)'}:${x.parts.join('·')}` : `${x.kind}:${x.msg.id}`))

// 断言里是中文，不管本机是什么语言
setLang('zh')

const at = '2025-01-01T00:00:00.000Z'
const tool = (kind: ToolUse['kind'], label: string, extra: Partial<ToolUse> = {}): ToolUse => ({
  kind,
  label,
  detail: '',
  ...extra,
})
const agent = (id: string, text: string, extra: Partial<TaskMessage> = {}): TaskMessage => ({
  id,
  role: 'agent',
  agentId: 'a1',
  step: '',
  text,
  tools: [],
  at,
  ...extra,
})
const panel = (id: string, kind: NonNullable<TaskMessage['panel']>, text: string): TaskMessage => ({
  ...agent(id, text),
  role: 'system',
  panel: kind,
})
/** 派了子任务的那条消息：界面上在派出的位置画子任务卡片 */
const spawned = (id: string, ids: string[]): TaskMessage => ({ ...agent(id, ''), role: 'system', spawned: ids })

test('foldStats：折叠行只统计这一段里的操作，改的文件不多时直接写文件名', () => {
  const msgs = [
    agent('m1', '', { thinking: '先看看', tools: [tool('read', 'README.md'), tool('read', 'README.md')] }),
    agent('m2', '第一段回复'),
  ]
  const stats = foldStats(msgs)
  assert.deepEqual(stats.shown, ['m2'])
  // 同一个文件读两次只算一个
  assert.deepEqual(stats.parts, [t('查看 {n} 个文件', { n: 1 }), t('思考 {n} 次', { n: 1 })])
  assert.equal(stats.failed, 0)

  // 改的文件不超过两个时写文件名，一眼看出这段动了哪里
  const edit = foldStats([
    agent('e1', '', { tools: [tool('edit', 'web/src/a.ts'), tool('edit', 'web/src/b.ts')] }),
    agent('e2', '改好了'),
  ])
  assert.deepEqual(edit.parts, [t('修改 {files}', { files: 'a.ts、b.ts' })])

  // 被拦下的写文件没有改成：不写「修改」，只算失败（用户 2026-12-25 看到后问「你改代码了？」）
  const denied = foldStats([
    agent('d1', '', { tools: [{ ...tool('edit', 'tests/find_chest.py'), failed: true }, tool('read', 'a.lua')] }),
    agent('d2', '查完了'),
  ])
  assert.deepEqual(denied.parts, [t('查看 {n} 个文件', { n: 1 })])
  assert.equal(denied.failed, 1)
})

test('foldStats：报错和子对话的提问不进统计，也不收进折叠', () => {
  const err: TaskMessage = { ...panel('x1', 'note', '出错了'), panel: undefined, error: true }
  const ask = panel('x2', 'ask', '请选择')
  assert.equal(keptOut(err), true)
  assert.equal(keptOut(ask), true)
  assert.equal(keptOut(panel('x3', 'background', '后台命令跑完了')), false)
  // 对话之间收发的消息摆在台面上：子对话的上报、父对话交代的话都不收进折叠
  const peer = { id: 'c1', title: '子对话', name: '程序', rel: 'child' as const, kind: 'report' as const, subject: '' }
  assert.equal(keptOut({ ...panel('x4', 'child', '【子对话状态】已完成'), peer }), true)

  const stats = foldStats([err, ask, agent('m1', '回复')])
  assert.deepEqual(stats.parts, [])
})

test('splitFolds：一段收尾后来了两条面板结果，再收尾时按发生顺序分成两段', () => {
  // 第一段：读文件 + 思考，然后一条回复
  const first = [
    agent('m1', '', { thinking: '先看这个文件', tools: [tool('read', 'README.md')] }),
    agent('m2', '第一段回复'),
  ]
  // 这一段收尾：记下折到第 2 条
  let cuts = markFold([], first.length)
  assert.deepEqual(cuts, [2])

  // 收尾后又来两条面板结果（后台命令、子任务交回），CLI 被拉起来接着做，然后再次收尾
  const rest = [
    panel('m3', 'background', '【面板】后台命令 `npm run test` 跑完了：成功'),
    panel('m4', 'helpers', '### 子任务\n结果'),
    agent('m5', '', { thinking: '接着跑测试', tools: [tool('run', 'npm run test')] }),
    agent('m6', '第二段回复'),
  ]
  const msgs = [...first, ...rest]
  cuts = markFold(cuts, msgs.length)
  assert.deepEqual(cuts, [2, 6])
  // 收尾时没有新内容就不再记一段，避免出现空段
  assert.deepEqual(markFold(cuts, msgs.length), [2, 6])

  const parts = splitFolds(msgs, cuts)
  // 最后一段（这次收尾之后新来的内容）是空的：收尾后没有新内容时不显示空段
  assert.equal(parts.length, 3)
  assert.deepEqual(
    parts.map((part) => part.map((m) => m.id)),
    [['m1', 'm2'], ['m3', 'm4', 'm5', 'm6'], []],
  )

  // 历史段原样保留：顺序、内容都不变，展开后看到的就是当时那段
  assert.deepEqual(parts[0], first)

  // 各段只统计自己那段：历史段没有面板结果，新段没有读文件
  const oldStats = foldStats(parts[0])
  assert.deepEqual(oldStats.shown, ['m2'])
  assert.deepEqual(oldStats.parts, [t('查看 {n} 个文件', { n: 1 }), t('思考 {n} 次', { n: 1 })])

  const newStats = foldStats(parts[1])
  assert.deepEqual(newStats.shown, ['m6'])
  assert.deepEqual(newStats.parts, [
    t('运行 {n} 条命令', { n: 1 }),
    t('思考 {n} 次', { n: 1 }),
    t('{n} 条面板结果', { n: 2 }),
  ])
})

test('splitFolds：没记过分段（这一轮第一次收尾）时还是整段，切点超出消息数时按现有消息切', () => {
  const msgs = [agent('m1', '', { thinking: '想' }), agent('m2', '回复')]
  const parts = splitFolds(msgs, [])
  assert.equal(parts.length, 1)
  assert.deepEqual(parts[0], msgs)
  // 记下的切点不会超过现在的消息数；万一超出也不丢消息（后面的段为空）
  assert.deepEqual(
    splitFolds(msgs, [99]).map((p) => p.map((m) => m.id)),
    [['m1', 'm2'], []],
  )
})

test('addFoldCut：同一轮收尾几次记几段，切走再回来还认得出', () => {
  assert.deepEqual(foldCuts('turn-a'), [])
  assert.deepEqual(addFoldCut('turn-a', 2), [2])
  // 收尾后没有新内容：不重复记同一位置
  assert.deepEqual(addFoldCut('turn-a', 2), [2])
  assert.deepEqual(addFoldCut('turn-a', 5), [2, 5])
  assert.deepEqual(foldCuts('turn-a'), [2, 5])
  // 别的轮互不影响
  assert.deepEqual(foldCuts('turn-b'), [])
})

test('addFoldCut：第一次画出来时这一轮已经收尾也记一段，之后接着输出时前面那段保持折叠', () => {
  // 刷新、切回页签、被下面的计划卡片挤成非最后一段：拿到的这一轮已经不是执行中，同样要记收尾位置
  const msgs = [agent('m1', '', { thinking: '想' }), agent('m2', '总结')]
  let cuts = addFoldCut('turn-c', msgs.length)
  assert.deepEqual(cuts, [2])
  // 子对话回报、后台命令结果把它重新拉起来，接着写了几条，再次收尾
  const all = [...msgs, panel('m3', 'background', '【面板】后台命令跑完了：成功'), agent('m4', '接着总结')]
  cuts = addFoldCut('turn-c', all.length)
  // 前面那段没被合并成一段：老内容折在上面，新内容另起一段
  assert.deepEqual(
    splitFolds(all, cuts).map((p) => p.map((m) => m.id)),
    [['m1', 'm2'], ['m3', 'm4'], []],
  )
  const old = splitFolds(all, cuts)[0]
  assert.deepEqual(foldStats(old).parts, [t('思考 {n} 次', { n: 1 })])
})

test('segOpenOf / toggleSegOpen：点开、收起的选择按「这一轮 + 第几段」记下，重新挂载时拿得到', () => {
  assert.equal(segOpenOf('turn-x#0'), false)
  assert.equal(toggleSegOpen('turn-x#0'), true)
  assert.equal(segOpenOf('turn-x#0'), true)
  // 别的段、别的轮不受影响
  assert.equal(segOpenOf('turn-x#1'), false)
  assert.equal(segOpenOf('turn-y#0'), false)
  // 再点一下收起
  assert.equal(toggleSegOpen('turn-x#0'), false)
  assert.equal(segOpenOf('turn-x#0'), false)
})

test('replyText：模型当成文字说出来的工具调用写法从正文里去掉了', () => {
  const markup = '看看这个\n<invoke name="read"><parameter name="p">a</parameter></invoke>'
  assert.equal(replyText(agent('m1', markup)), '看看这个')
  // 用户消息原样显示
  assert.equal(replyText({ ...agent('u1', markup), role: 'user' }), markup)
})

/** 面板工具的一次调用：CLI 报上来的名字带服务名前缀 */
const ptool = (name: string, input: Record<string, unknown> = {}, extra: Partial<ToolUse> = {}): ToolUse =>
  tool('other', `panel · ${name}`, { name: `mcp__panel-1__${name}`, input: JSON.stringify(input), ...extra })

/** 一份长报告：带标题和表格（3C 接口对比那次的形状，内容是编的） */
const REPORT = [
  '对比结论如下，这次只做只读分析，没有动代码。',
  '',
  '## 一、对方提供的接口（共 11 个）',
  '',
  '| 类别 | 接口 |',
  '| --- | --- |',
  '| 初始化 | `InitA`、`InitB` |',
  '',
  '## 二、当前接入了多少',
  '',
  '**0 个。** 只有注释。',
].join('\n')

/**
 * 2026-12-02 用户报的那次（脱敏）：读文件 → 一句预告 → 记计划 → 长报告 → 面板提醒 → end_turn 被拒 → 一句交代。
 * 以前按位置挑「总结」挑中了预告，报告被折进协调小行
 */
const reportedCase = () => [
  agent('r1', '我先看这张接口清单', { tools: [tool('read', 'a.lua')] }),
  agent('r2', '', { tools: [tool('search', 'PlotGameplay'), tool('read', 'b.lua')] }),
  agent('r3', '对比已经查清，我把这一步记进计划并标完成，然后给你逐项对比结论。'),
  agent('r4', '', { tools: [ptool('set_plan', { partial: true })] }),
  agent('r5', REPORT),
  panel('r6', 'hook', '【用户插话还没有着落】……'),
  agent('r7', '', { tools: [ptool('end_turn', { outcome: 'done' }, { failed: true, output: '【没有结束】' })] }),
  agent('r8', '这一轮到此结束，等子对话推回结果再继续。'),
]

test('foldLayout：报告在两次收尾动作中间也留在外面（用户 2026-12-02 报的）', () => {
  const l = foldLayout(reportedCase())
  assert.deepEqual(shownIds(l), ['r5', 'r8'])
  assert.deepEqual(shape(l), [
    `fold:${[t('查看 {n} 个文件', { n: 2 }), t('搜索 {n} 次', { n: 1 }), t('{name} {n} 次', { name: t('更新计划'), n: 1 }), t('{n} 段说明', { n: 2 })].join('·')}`,
    'agent:r5',
    `fold:${[t('{name} {n} 次', { name: t('结束这一轮'), n: 1 }), t('{n} 条面板结果', { n: 1 })].join('·')}`,
    'agent:r8',
  ])
  // 第二行折叠条带着那次失败
  const second = l.items[2]
  assert.equal(second.kind === 'fold' && second.failed, 1)
})

test('foldLayout：夹在派单和验收中间的汇报（列表 3 项）不收进折叠', () => {
  const msgs = [
    agent('a1', '', { tools: [tool('read', 'a.lua')] }),
    agent('a2', '已交回子对话，这次追加的几点：\n\n- 菜单只留两项\n- 底层接口保留\n- 状态改成屏幕显示', {
      tools: [ptool('send_to_conversation', { id: 'c1' })],
    }),
    agent('a3', '', { tools: [tool('read', 'b.lua'), tool('run', 'luac -p b.lua')] }),
    agent('a4', '验收通过'),
  ]
  assert.deepEqual(shownIds(foldLayout(msgs)), ['a2', 'a4'])
})

test('foldLayout：短说明是过程，收进折叠行；最后一段话总在外面', () => {
  const msgs = [agent('n1', '我先看看代码'), agent('n2', '改好了', { tools: [tool('read', 'a.ts')] })]
  const l = foldLayout(msgs)
  assert.deepEqual(shownIds(l), ['n2'])
  assert.deepEqual(foldStats(msgs).parts, [t('查看 {n} 个文件', { n: 1 }), t('{n} 段说明', { n: 1 })])
})

test('foldLayout：用户发了下一条、又分了段，上一段的摆法不变（用户 2026-12-02）', () => {
  const before = shape(foldLayout(reportedCase()))
  // 分段后前一段是同一串消息：摆法只由消息决定，和收尾了几次、后面来了什么无关
  const [first] = splitFolds([...reportedCase(), panel('r9', 'background', '后台命令跑完了')], [8])
  assert.deepEqual(shape(foldLayout(first)), before)
})

test('foldLayout：设置里调的几类——短说明显示、失败单独一行、过程全显示', () => {
  const prefs = { ...DEFAULT_DISPLAY_PREFS }
  const note = foldLayout(reportedCase(), undefined, { ...prefs, note: 'open' })
  assert.deepEqual(shownIds(note), ['r1', 'r3', 'r5', 'r8'])
  const line = foldLayout(reportedCase(), undefined, { ...prefs, failed: 'line' })
  assert.ok(line.items.some((x) => x.kind === 'kept' && x.msg.id === 'r7' && x.tools[0] === 0))
  const all = foldLayout(reportedCase(), undefined, { ...prefs, process: 'open', note: 'open' })
  assert.ok(!all.items.some((x) => x.kind === 'fold'))
})

test('不变量：不管设置怎么调，报告和最后一段话都不在折叠里（ADR 0090）', () => {
  const variants: DisplayPrefs[] = [
    DEFAULT_DISPLAY_PREFS,
    { ...DEFAULT_DISPLAY_PREFS, report: { chars: 99999, listItems: 99, code: false } },
    { ...DEFAULT_DISPLAY_PREFS, note: 'closed', process: 'closed', failed: 'tally' },
  ]
  for (const prefs of variants) {
    const l = foldLayout(reportedCase(), undefined, prefs)
    assert.deepEqual(
      pinnedInFolds(l.items, (m) => isReportText(m.text, prefs) || m.id === 'r8'),
      [],
    )
    assert.ok(shownIds(l).includes('r5'))
  }
  // 门槛调到范围外会被夹回来：500 字以上的话一定算报告
  assert.equal(
    isReportText('字'.repeat(600), { ...DEFAULT_DISPLAY_PREFS, report: { chars: 99999, listItems: 99, code: false } }),
    true,
  )
})

test('foldLayout：还没办完的派单留在外面，不算进折叠行；办完后才收进去', () => {
  const msgs = [
    agent('m1', '', { tools: [tool('read', 'a.ts')] }),
    spawned('sp', ['h1']),
    agent('m2', '', { tools: [tool('read', 'b.ts')] }),
    agent('m3', '排查下来主要是两处'),
  ]
  const running = foldLayout(msgs, (d) => d.key === 'sp#-1')
  assert.deepEqual([...running.open], ['sp#-1'])
  assert.ok(running.items.some((x) => x.kind === 'kept' && x.spawned))
  assert.ok(!foldStats(msgs, (d) => d.key === 'sp#-1').parts.includes(t('派出 {n} 个子任务', { n: 1 })))
  const done = foldLayout(msgs)
  assert.deepEqual([...done.open], [])
  assert.ok(foldStats(msgs).parts.includes(t('派出 {n} 个子任务', { n: 1 })))
})

test('foldLayout：干完活一句话都没说（被插话打断、被停止）时最后那句说明留在外面', () => {
  const msgs = [
    agent('m1', '有 160 条相关记录，我看具体内容', { tools: [tool('search', 'x')] }),
    agent('m2', '', { tools: [tool('read', 'a.ts'), tool('search', 'y')] }),
  ]
  const l = foldLayout(msgs)
  assert.deepEqual(shownIds(l), ['m1'])
  // m1 自己的搜索在它前面一行，m2 的过程在它后面一行
  assert.deepEqual(
    l.items.map((x) => x.kind),
    ['fold', 'agent', 'fold'],
  )
})

test('foldLayout：后面只有收尾动作（交建议、查工具定义）的那行折叠条不出', () => {
  const lookup = tool('other', 'select:mcp__panel__suggest_next_step', { name: 'ToolSearch' })
  const msgs = [
    agent('m1', '', { tools: [tool('edit', 'a.ts')] }),
    agent('m2', '## 结论\n改好了，测试通过'),
    agent('m3', '已提交建议', { tools: [lookup, ptool('suggest_next_step', { text: '下一步' })] }),
  ]
  const l = foldLayout(msgs)
  assert.deepEqual(shownIds(l), ['m2', 'm3'])
  assert.deepEqual(
    l.items.filter((x) => x.kind === 'fold').map((x) => x.kind === 'fold' && x.show),
    [true, false],
  )
})

test('registerDisplayRule：插件登记的规则能把卡片留在外面，但改不了必显', () => {
  const card = tool('other', 'ue · gametest', { name: 'mcp__ue__ue_gametest' })
  const msgs = [agent('g1', '', { tools: [tool('read', 'a'), card] }), agent('g2', '跑完了')]
  const off = registerDisplayRule({
    id: 'test.card',
    title: '测试卡片',
    desc: '',
    group: 'tunable',
    source: 'test',
    match: (p) => p.kind === 'tool' && p.tool.name === 'mcp__ue__ue_gametest',
    level: () => 'shown',
  })
  try {
    const l = foldLayout(msgs)
    assert.ok(l.items.some((x) => x.kind === 'kept' && x.msg.id === 'g1' && x.tools.join() === '1'))
    assert.ok(listDisplayRules().some((r) => r.id === 'test.card'))
  } finally {
    off()
  }
  assert.ok(!listDisplayRules().some((r) => r.id === 'test.card'))
})

test('textForm：只数字数和结构，代码块里的列表不算', () => {
  const f = textForm('## 标题\n- a\n- b\n```\n- c\n- d\n```\n| a | b |\n| --- | --- |')
  assert.deepEqual(f, { chars: f.chars, headings: 1, tables: 1, codeBlocks: 1, listItems: 2 })
})

test('foldLayout：插件登记了卡片的调用（GameTest 跑测试）默认单独一行留在外面，设置里能收回折叠', () => {
  const run = tool('other', 'ue · ue_gametest', { name: 'mcp__ue__ue_gametest' })
  const msgs = [agent('g1', '', { tools: [tool('read', 'a'), run] }), agent('g2', '跑完了')]
  const card = (x: ToolUse) => x.name === 'mcp__ue__ue_gametest'
  const l = foldLayout(msgs, undefined, DEFAULT_DISPLAY_PREFS, card)
  assert.ok(l.items.some((x) => x.kind === 'kept' && x.msg.id === 'g1' && x.tools.join() === '1'))
  const off = foldLayout(msgs, undefined, { ...DEFAULT_DISPLAY_PREFS, cards: 'closed' }, card)
  assert.ok(!off.items.some((x) => x.kind === 'kept'))
})

/** 2026-12-05 用户报的那次（脱敏）：DeepSeek 连着在 UE 里执行 Lua，每次自动放行都记一条没挂上卡片的系统消息 */
const grantNote = (id: string): TaskMessage => ({
  ...agent(id, '按这个对话的放行规则自动允许（在 UE 里执行 Lua 代码）'),
  role: 'system',
  grant: { via: 'rule', rule: 'plugin:ue:lua-exec', label: '在 UE 里执行 Lua 代码', title: 'x' },
})
const lua = () => tool('other', 'ue · ue_lua', { name: 'MCP', input: '{"action":"exec","code":"return 1"}' })

test('foldLayout：连续的自动放行记录合成一行，不把相邻的过程切成一行一行（用户 2026-12-05）', () => {
  const msgs = [
    agent('g1', '', { thinking: '想', tools: [lua()] }),
    grantNote('n1'),
    agent('g2', '', { thinking: '想', tools: [lua()] }),
    grantNote('n2'),
    agent('g3', '', { thinking: '想', tools: [lua(), tool('run', 'ls')] }),
    grantNote('n3'),
    agent('g4', '查清了。'),
  ]
  const l = foldLayout(msgs)
  // 第一条放行记录是合并行（「自动允许 3 次」），后两条合进它，不再出现、也不切断折叠
  assert.deepEqual(
    l.items.map((x) => (x.kind === 'fold' ? 'fold' : `${x.kind}:${x.msg.id}`)),
    ['fold', 'kept:n1', 'fold', 'agent:g4'],
  )
  const second = l.items[2]
  assert.ok(second.kind === 'fold')
  assert.deepEqual(second.parts, [
    t('运行 {n} 条命令', { n: 1 }),
    t('{name} {n} 次', { name: 'ue_lua', n: 2 }),
    t('思考 {n} 次', { n: 2 }),
  ])
})

test('foldStats：别的工具按名字归总，种类多了只写最常用的两种，剩下的算其他操作', () => {
  const mcp = (name: string) => tool('other', `srv · ${name}`, { name: 'MCP' })
  const few = foldStats([agent('m1', '', { tools: [mcp('a'), mcp('a'), mcp('b')] }), agent('m2', '好了')])
  assert.deepEqual(few.parts, [t('{name} {n} 次', { name: 'a', n: 2 }), t('{name} {n} 次', { name: 'b', n: 1 })])
  const many = foldStats([
    agent('m1', '', { tools: [mcp('a'), mcp('a'), mcp('a'), mcp('b'), mcp('b'), mcp('c'), mcp('d')] }),
    agent('m2', '好了'),
  ])
  assert.deepEqual(many.parts, [
    t('{name} {n} 次', { name: 'a', n: 3 }),
    t('{name} {n} 次', { name: 'b', n: 2 }),
    t('其他操作 {n} 次', { n: 2 }),
  ])
})
