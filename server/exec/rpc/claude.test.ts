/**
 * Claude Code 的提问走原生 AskUserQuestion：CLI 发 control_request(can_use_tool)，面板转成提问卡片，
 * 用户的选择再写回 updatedInput.answers。这条链路断了，模型提问就只剩纯文本。
 * 运行：npm run test:unit
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { CliEvent } from '../parsers.ts'
import type { RpcContext } from './types.ts'
import { claudeAdapter, claudeAsk } from './claude.ts'

/** 只记下发出的记录和事件，够检查适配器的转换和回话 */
function fakeCtx() {
  const events: CliEvent[] = []
  const sent: any[] = []
  const ctx = {
    cwd: '/tmp',
    input: '',
    images: [],
    finished: false,
    send: (r: Record<string, unknown>) => sent.push(r),
    request: async () => undefined,
    emit: (e: CliEvent | CliEvent[]) => events.push(...(Array.isArray(e) ? e : [e])),
    finish: async () => false,
    hold: () => {},
  } as unknown as RpcContext
  return { ctx, events, sent }
}

function askRequest(id: string, questions: unknown[]) {
  return {
    type: 'control_request',
    request_id: id,
    request: { subtype: 'can_use_tool', tool_name: 'AskUserQuestion', input: { questions } },
  }
}

test('Claude Code：AskUserQuestion 换成提问卡片', () => {
  const ask = claudeAsk('AskUserQuestion', {
    questions: [
      {
        header: '发布',
        question: '要发到线上吗？',
        options: [{ label: '发', description: '直接上线' }, { label: '先不发' }],
      },
    ],
  })
  assert.equal(ask.kind, 'question')
  assert.equal(ask.title, '要发到线上吗？')
  assert.equal(ask.detail, '发布')
  // 单选时 options 是可直接点的标签；完整的问题列表也带出去（一次可以问几个）
  assert.deepEqual(ask.options, ['发', '先不发'])
  assert.deepEqual(ask.questions, [
    {
      header: '发布',
      question: '要发到线上吗？',
      options: [
        { label: '发', description: '直接上线' },
        { label: '先不发', description: '' },
      ],
      multiSelect: false,
    },
  ])
})

test('Claude Code：control_request 里的提问转成卡片，回答写回 updatedInput.answers（拒绝时回 deny）', () => {
  const { ctx, events, sent } = fakeCtx()
  const adapter = claudeAdapter({ cwd: '/tmp', input: '', parse: () => [] })
  adapter.request!(
    ctx,
    askRequest('req-1', [
      { header: '方案', question: '用哪种？', options: [{ label: 'A' }, { label: 'B' }] },
      { header: '时间', question: '什么时候发？', options: [{ label: '现在' }] },
    ]),
  )
  assert.equal(events.length, 1)
  const ask = events[0]
  assert.equal(ask.type, 'ask')
  if (ask.type !== 'ask') return
  assert.equal(ask.kind, 'question')
  assert.equal(ask.title, '用哪种？')
  assert.deepEqual(ask.options, ['A', 'B'])

  ask.reply({ allow: true, answers: ['A', '现在'] })
  const res = sent[0].response
  assert.equal(res.subtype, 'success')
  assert.equal(res.request_id, 'req-1')
  assert.equal(res.response.behavior, 'allow')
  // 答案按问题原文对上，Claude Code 靠它接着往下跑
  assert.deepEqual(res.response.updatedInput.answers, { '用哪种？': 'A', '什么时候发？': '现在' })

  // 拒绝：回 deny，带上用户的话，CLI 把这句交给模型
  const deny = fakeCtx()
  claudeAdapter({ cwd: '/tmp', input: '', parse: () => [] }).request!(
    deny.ctx,
    askRequest('req-2', [{ header: '', question: '要发吗？', options: [{ label: '发' }] }]),
  )
  const refused = deny.events[0]
  assert.equal(refused.type, 'ask')
  if (refused.type !== 'ask') return
  refused.reply({ allow: false, answer: '先别发' })
  assert.deepEqual(deny.sent[0].response.response, { behavior: 'deny', message: '用户拒绝了：先别发' })
})

test('Claude Code：一轮结束把 stop_reason 交给 finish，日志才能分清是模型自己收尾还是被截断', () => {
  const { ctx } = fakeCtx()
  const got: unknown[][] = []
  ;(ctx as { finish: unknown }).finish = async (...a: unknown[]) => (got.push(a), false)
  const adapter = claudeAdapter({
    cwd: '/tmp',
    input: '',
    parse: () => [{ type: 'result', ok: true, stopReason: 'end_turn' }],
  })
  adapter.message!(ctx, { type: 'result' })
  assert.deepEqual(got[0], [true, undefined, 0, 'end_turn'])
})

test('Claude Code：改文件的审批带要改的内容和按目录的放行规则；命令都算一类', () => {
  const edit = claudeAsk('Edit', { file_path: 'src/a.ts', old_string: 'x = 1', new_string: 'x = 2' })
  assert.equal(edit.kind, 'file')
  assert.match(edit.diff ?? '', /-x = 1\n\+x = 2/)
  assert.equal(edit.rule, 'file:src/')
  const write = claudeAsk('Write', { file_path: 'b.md', content: '# 标题\n' })
  assert.match(write.diff ?? '', /\+# 标题/)
  // 命令一律是「所有命令」这一类（用户 2026-12-21）
  assert.equal(claudeAsk('Bash', { command: 'rm -rf dist' }).rule, 'command:*')
  // 用 action 分动作的工具按动作记：放行 list 不等于放行 delete；没有 action 的按工具名
  assert.equal(
    claudeAsk('mcp__ue__ue_asset', { action: 'delete', path: '/Game/A' }).rule,
    'tool:mcp__ue__ue_asset:delete',
  )
  const log = claudeAsk('mcp__ue__ue_log', { lines: 20 })
  assert.equal(log.rule, 'tool:mcp__ue__ue_log')
  // 自带的查找、读文件工具标成只读（面板不弹卡，见 server/grants/auto.ts），标题带上查的是什么；别的工具不标
  const glob = claudeAsk('Glob', { pattern: '*p4config*', path: 'G:/Project' })
  assert.deepEqual([glob.readOnly, glob.title, glob.rule], [true, '使用工具：Glob *p4config*', 'tool:Glob'])
  assert.ok(!log.readOnly && !edit.readOnly)
})

test('Claude Code：只读规划做完的 ExitPlanMode 显示成方案审批，不给「一直允许」', () => {
  const ask = claudeAsk('ExitPlanMode', { plan: '1. 改 a.ts\n2. 跑测试' })
  assert.equal(ask.title, 'Agent 规划好了，按这个方案开始改？')
  assert.equal(ask.detail, '1. 改 a.ts\n2. 跑测试')
  assert.equal(ask.rule, undefined)
})

test('Claude Code：每轮第一次有输出时就要一次上下文细分，不靠结尾那次（没人看着的对话回复完就关进程）', async () => {
  const { ctx, events } = fakeCtx()
  const asked: any[] = []
  ctx.request = (async (r: any) => {
    asked.push(r)
    return {
      response: {
        subtype: 'success',
        response: { categories: [{ name: 'Skills', tokens: 4200 }], maxTokens: 1000, skills: { skillFrontmatter: [] } },
      },
    }
  }) as RpcContext['request']
  const a = claudeAdapter({ cwd: '/tmp', input: '第一句', parse: () => [] })
  a.message(ctx, { type: 'system', subtype: 'session_title_changed' })
  assert.equal(asked.length, 0, 'init 之前问到的自动压缩触发点还不是真的')
  a.message(ctx, { type: 'system', subtype: 'init' })
  a.message(ctx, { type: 'assistant', message: { content: [] } })
  await new Promise((r) => setTimeout(r, 0))
  assert.equal(asked.length, 1, '一轮只在开头要一次')
  assert.equal(asked[0].request.subtype, 'get_context_usage')
  assert.ok(
    events.some((e) => e.type === 'context'),
    '细分交给了面板',
  )
  // 下一轮（保活时同一进程）开头再要一次
  a.next!(ctx, '第二句')
  a.message(ctx, { type: 'system', subtype: 'init' })
  assert.equal(asked.length, 2)
})
