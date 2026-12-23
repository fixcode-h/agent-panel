/**
 * CLI 输出解析测试：用 fixtures/ 里录下的输出样本跑一遍解析，检查整理出来的文字、思考、工具调用、用量和结果。
 * CLI 升级后输出格式变了，在这里最先发现。运行：npm run test:unit
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { claudeParser, commandCodeParser, parserFor, type CliEvent } from './parsers.ts'
import { getCli } from '../../shared/clis.ts'
import { Settings } from '../../shared/schema.ts'
import { cliSettings, mergeCliEnv, readCliEnvText, splitCliEnv } from '../../shared/settings.ts'
import { codexAppSession } from './rpc/codex.ts'
import { unwrapShell } from '../../shared/shell-command.ts'
import { classifyError } from '../../shared/alerts.ts'

const CWD = '/work/shop'
const tick = () => new Promise((r) => setTimeout(r, 0))
const fixture = (name: string) =>
  readFileSync(path.join(import.meta.dirname, 'fixtures', name), 'utf8')
    .split('\n')
    .filter((l) => l.trim())
    .map((l) => JSON.parse(l))

/** 把事件整理成页面上看到的样子：回复文字、思考、工具调用、用量合计 */
function summarize(events: CliEvent[]) {
  let text = ''
  let thinking = ''
  const tools: { kind: string; label: string; detail: string; id?: string; output?: string; failed?: boolean }[] = []
  const files: { path: string; add: number; del: number }[] = []
  const usage = { input: 0, output: 0, read: 0, write: 0, cost: 0, context: 0, window: 0, model: '' }
  const results: { ok: boolean; error?: string }[] = []
  let session = ''
  let todos: { text: string; status: string }[] = []
  let patch = ''
  for (const e of events) {
    if (e.type === 'text_delta' || e.type === 'text') text += e.text
    else if (e.type === 'thinking') thinking += e.text
    else if (e.type === 'tool') {
      tools.push({ kind: e.tool.kind, label: e.tool.label, detail: e.tool.detail, id: e.id, failed: e.tool.failed })
      if (e.file) files.push(e.file)
    } else if (e.type === 'tool_result') {
      const tool = tools.find((x) => x.id === e.id)
      if (tool) Object.assign(tool, { output: e.output, failed: e.failed })
      if (e.patch) patch = e.patch
    } else if (e.type === 'tool_delta') {
      // 快照是到目前为止的全部输出，其余是新增的一段
      const tool = tools.find((x) => x.id === e.id)
      if (tool) tool.output = e.snapshot ? e.text : (tool.output ?? '') + e.text
    } else if (e.type === 'usage') {
      usage.input += e.addInput ?? 0
      usage.output += e.addOutput ?? 0
      usage.read += e.addCacheRead ?? 0
      usage.write += e.addCacheWrite ?? 0
      usage.cost += e.addCost ?? 0
      if (e.context) usage.context = e.context
      if (e.window) usage.window = e.window
      if (e.model) usage.model = e.model
    } else if (e.type === 'session') session = e.id
    else if (e.type === 'todos') todos = e.todos
    else if (e.type === 'result') results.push({ ok: e.ok, error: e.error })
  }
  return { text, thinking, tools, files, usage, results, session, todos, patch }
}

test('Claude Code：stream-json 的文字、思考、工具、待办和用量', () => {
  const parse = claudeParser(CWD)
  const s = summarize(fixture('claude-stream.jsonl').flatMap((o) => parse(o)))
  assert.equal(s.session, 'sess-claude-1')
  // 流式输出过的文字不再从 assistant 消息里重复一遍；两条消息之间不多出空行
  assert.equal(s.text, '我先读一下角标组件。改好了：角标现在订阅购物车数量。')
  assert.equal(s.thinking, '先看看角标组件怎么订阅购物车。')
  assert.deepEqual(
    s.tools.map((x) => [x.kind, x.label, x.detail]),
    [
      ['read', 'src/CartBadge.tsx', ''],
      ['edit', 'src/CartBadge.tsx', '+2 -1'],
      ['other', '更新待办清单', '3 项'],
    ],
  )
  assert.match(s.tools[0].output ?? '', /CartBadge/)
  assert.deepEqual(s.files, [{ path: 'src/CartBadge.tsx', add: 2, del: 1 }])
  assert.match(s.patch, /^@@ -2,1 \+2,2 @@\n-  const n = useCart\(\)\.count/)
  assert.deepEqual(s.todos, [
    { text: '读角标组件', status: 'done' },
    { text: '正在改成订阅数量', status: 'running' },
    { text: '跑测试', status: 'pending' },
  ])
  // 流式过程中按每条消息累计，最后用 result 的总数补齐差额：合计等于 result 给的总数（输入含缓存）
  assert.deepEqual(
    { input: s.usage.input, output: s.usage.output, read: s.usage.read, write: s.usage.write },
    { input: 48050, output: 198, read: 47000, write: 1000 },
  )
  assert.equal(s.usage.cost, 0.0412)
  assert.equal(s.usage.window, 200000)
  assert.equal(s.usage.context, 16208, '上下文是最后一次请求的输入')
  assert.equal(s.usage.model, 'claude-sonnet-4-5')
  assert.deepEqual(s.results, [{ ok: true, error: undefined }])

  // 保活：同一个进程接着跑下一轮。stream-json 常驻时 total_cost_usd 是会话累计值，
  // 只记比上一轮多出来的部分；usage 是本轮的，流式累计要按轮清零，第二轮没推流式事件时由 result 补上
  const second = summarize(
    parse({
      type: 'result',
      subtype: 'success',
      session_id: 'sess-claude-1',
      total_cost_usd: 0.0612,
      usage: { input_tokens: 30, cache_read_input_tokens: 2000, output_tokens: 10 },
    }),
  )
  assert.ok(Math.abs(second.usage.cost - 0.02) < 1e-9, '费用按会话累计做差，不重复累加')
  assert.deepEqual(
    { input: second.usage.input, output: second.usage.output, read: second.usage.read, write: second.usage.write },
    { input: 2030, output: 10, read: 2000, write: 0 },
    '第二轮没推流式事件时由 result 补上本轮用量',
  )

  // 有的网关（本机用的代理）流式 message_start 报的输入用量全是 0，真实输入只在完整消息的 usage 里：
  // message_start 的 0 不当成上下文占用（否则会把上一条有效值盖成 0），完整消息补上这次请求的输入
  const gw = claudeParser(CWD)
  const start = gw({
    type: 'stream_event',
    event: {
      type: 'message_start',
      message: {
        id: 'gm1',
        model: 'deepseek-v4.1-flash',
        content: [],
        usage: { input_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 0 },
      },
    },
  })
  assert.equal(
    start.find((e) => e.type === 'usage' && e.context !== undefined),
    undefined,
    '0 不当成上下文占用',
  )
  // 完整消息带着真实用量：input_tokens 不含缓存，缓存读取要加上
  const done = gw({
    type: 'assistant',
    message: {
      id: 'gm1',
      model: 'deepseek-v4.1-flash',
      usage: { input_tokens: 25733, cache_creation_input_tokens: 0, cache_read_input_tokens: 384, output_tokens: 12 },
      content: [{ type: 'text', text: '好了' }],
    },
  })
  const usage = done.find((e): e is Extract<CliEvent, { type: 'usage' }> => e.type === 'usage')
  assert.ok(usage, '完整消息的用量要交给面板')
  assert.equal(usage.context, 26117, '上下文 = 输入 + 缓存读取')
  // 累计由 message_start / result 负责，这条只补上下文，不能重复加
  assert.equal(usage.addInput, undefined)
  assert.equal(usage.addCacheRead, undefined)
  assert.equal(usage.addOutput, undefined)
})

test('Claude Code：出错的结果、Bash 的退出码；每次模型回应开头报 request_start，写工具入参算在输出', () => {
  const parse = claudeParser(CWD)
  // 插话收下后说完的那段话以 request_start 为界，之后的回应排在用户消息后面
  assert.deepEqual(parse({ type: 'stream_event', event: { type: 'message_start', message: { id: 'm1' } } }), [
    { type: 'request_start' },
  ])
  // 自动压缩：开始时报 compacting（先放一行转圈）；post_tokens 只算压缩后的消息，不当整个上下文
  assert.deepEqual(parse({ type: 'system', subtype: 'status', status: 'compacting' }), [{ type: 'compacting' }])
  assert.deepEqual(
    parse({
      type: 'system',
      subtype: 'compact_boundary',
      compact_metadata: { pre_tokens: 415300, post_tokens: 11900 },
    }),
    [{ type: 'compacted', before: 415300, messages: 11900 }],
  )
  // 写大文件时入参能流一两分钟：不报出来，没有响应的检测会把它当成卡住
  assert.deepEqual(
    parse({
      type: 'stream_event',
      event: { type: 'content_block_delta', delta: { type: 'input_json_delta', partial_json: '{"file' } },
    }),
    [{ type: 'gen', text: '{"file' }],
  )
  // 开头报 0、结尾 message_delta 才报真实输入的网关（DeepSeek 等）：0 不当上下文，结尾报的才算（用户报过上下文一直是 0）
  const zero = parse({
    type: 'stream_event',
    event: { type: 'message_start', message: { id: 'm2', usage: { input_tokens: 0, output_tokens: 0 } } },
  })
  assert.ok(!zero.some((e) => e.type === 'usage' && 'context' in e), '开头报 0 不覆盖上下文')
  const tail = parse({
    type: 'stream_event',
    event: { type: 'message_delta', usage: { input_tokens: 1200, cache_read_input_tokens: 800, output_tokens: 5 } },
  })
  assert.equal((tail.find((e) => e.type === 'usage' && 'context' in e) as { context?: number })?.context, 2000)
  // 一轮结束时带上模型停下的原因（流式 message_delta 里报的最后一次），排查「说了要做却没调工具」用
  parse({
    type: 'stream_event',
    event: { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 3 } },
  })
  const end = parse({
    type: 'result',
    subtype: 'success',
    is_error: false,
    usage: { input_tokens: 1, output_tokens: 3 },
  })
  assert.equal((end.find((e) => e.type === 'result') as { stopReason?: string }).stopReason, 'end_turn')
  const s = summarize([
    ...parse({ type: 'system', subtype: 'init', session_id: 's2' }),
    ...parse({
      type: 'result',
      subtype: 'error_max_turns',
      is_error: true,
      session_id: 's2',
      total_cost_usd: 0,
      usage: { input_tokens: 0, output_tokens: 0 },
    }),
  ])
  assert.deepEqual(s.results, [{ ok: false, error: 'error_max_turns' }])

  // Bash 的 tool_use_result 带着退出码
  const [ok] = parse({
    type: 'user',
    message: {
      role: 'user',
      content: [{ tool_use_id: 't1', type: 'tool_result', content: 'Command exited with code 1', is_error: true }],
    },
    // Bash 的 tool_use_result 是 { code, stdout, stderr }：退出码在这里，不在 content 里
    tool_use_result: { code: 1, stdout: '', stderr: 'fatal: not a git repository' },
  })
  assert.equal(ok.type, 'tool_result')
  assert.equal((ok as { exitCode?: number }).exitCode, 1, '失败的工具行要能拿到退出码')
  // 不是 Bash 的结果、或者 CLI 没报 code 时不要凭空写一个 0
  const [edit] = parse({
    type: 'user',
    message: {
      role: 'user',
      content: [{ tool_use_id: 't2', type: 'tool_result', content: 'updated' }],
    },
    tool_use_result: { filePath: `${CWD}/src/a.ts`, structuredPatch: [] },
  })
  assert.equal((edit as { exitCode?: number }).exitCode, undefined)
})

/**
 * deepseek 中转网关（真实抓到的顺序）：推理 delta 记在回复条目的 id 下，推理条目完成时 id 不同；
 * 同一条回复发两次 item/started。思考和正文都只出一次，不多出一段空回复
 */
test('Claude Code：重试用完就结束（result 前没等到模型回应）时补一条 retry_failed', () => {
  const parse = claudeParser(CWD)
  parse({ type: 'system', subtype: 'api_retry', attempt: 10, max_retries: 10, error_status: 529, error: 'overloaded' })
  const end = parse({
    type: 'result',
    subtype: 'error_during_execution',
    is_error: true,
    result: 'API Error: 529 overloaded',
  })
  const failed = end.find((e) => e.type === 'notice')
  assert.deepEqual(failed, {
    type: 'notice',
    text: '自动重试 10 次后仍然失败：API Error: 529 overloaded',
    failed: true,
    kind: 'retry_failed',
    attempt: 10,
    error: 'API Error: 529 overloaded',
  })
  // 没在重试时结束一轮不补
  assert.ok(!parse({ type: 'result', subtype: 'success', result: 'ok' }).some((e) => e.type === 'notice'))
})

test('Claude Code：输出断流重新请求后这一轮就以 error_during_execution 结束：失败行带上断流原因', () => {
  const parse = claudeParser(CWD)
  parse({ type: 'stream_event', event: { type: 'message_stop' }, abandoned_blocks: [{ type: 'text' }] })
  const end = parse({ type: 'result', subtype: 'error_during_execution', is_error: true })
  const failed = end.find((e) => e.type === 'notice')
  assert.ok(failed && failed.type === 'notice' && failed.kind === 'retry_failed')
  assert.equal(failed.text, '自动重试 1 次后仍然失败：error_during_execution · stream idle timeout')
  // 原因带上后归到「网络」，不笼统显示成「Agent 执行失败」
  assert.equal(classifyError(failed.text), 'network')
})

test('Claude Code：网关出错时自己重试（api_retry）画成「正在重试」，模型回应开始后收成已恢复', () => {
  const parse = claudeParser(CWD)
  // Claude Code 2.1.316 对着返回 529 的网关实测输出的行（去掉了 session_id / uuid）
  const retry = (attempt: number, delay: number) => ({
    type: 'system',
    subtype: 'api_retry',
    attempt,
    max_retries: 10,
    retry_delay_ms: delay,
    error_status: 529,
    error: 'overloaded',
  })
  const first = parse(retry(1, 594))
  assert.deepEqual(first, [
    {
      type: 'notice',
      text: '模型请求失败，1 秒后第 1/10 次重试：529 overloaded',
      kind: 'retry',
      attempt: 1,
      maxAttempts: 10,
      error: '529 overloaded',
    },
  ])
  const second = parse(retry(2, 4259))
  assert.equal((second[0] as { attempt: number }).attempt, 2)
  assert.match((second[0] as { text: string }).text, /4 秒后第 2\/10 次重试/)
  // 重试接上了：模型回应开头先报 retry_ok，再照常报 request_start；之后不再重复报
  const back = parse({ type: 'stream_event', event: { type: 'message_start', message: { id: 'm1' } } })
  assert.deepEqual(back[0], { type: 'retry_ok', text: '第 2 次重试成功了，接着做。', attempt: 2 })
  assert.ok(back.some((e) => e.type === 'request_start'))
  const later = parse({ type: 'stream_event', event: { type: 'message_start', message: { id: 'm2' } } })
  assert.ok(!later.some((e) => e.type === 'retry_ok'))
  // 首字节超时：网关连响应头都没回，error 只有 unknown，等了多久在 waited_ms 里（用户 2026-11-03 报子任务一启动就重试）
  const ttfb = parse({
    type: 'system',
    subtype: 'api_retry',
    attempt: 1,
    max_retries: 10,
    error: 'unknown',
    waited_ms: 60_012,
  })
  assert.equal((ttfb[0] as { error: string }).error, 'unknown 等了 60 秒没收到响应头（首字节超时）')
  // 2.1.318 把等待时间挪进了 no_response（实测输出）：同样认出来，并带上 waitedMs 让面板不再另算安静了多久
  const nested = claudeParser(CWD)({
    type: 'system',
    subtype: 'api_retry',
    attempt: 1,
    max_retries: 10,
    error_status: null,
    error: 'unknown',
    no_response: { waited_ms: 45_100, retry_wait_ms: 500 },
  })
  assert.equal((nested[0] as { error: string }).error, 'unknown 等了 45 秒没收到响应头（首字节超时）')
  assert.equal((nested[0] as { waitedMs: number }).waitedMs, 45_100)
  // 输出到一半断流：message_stop 带 abandoned_blocks、不发 api_retry（2.1.318 对真实网关实测），同样画成「正在重试」
  const cut = claudeParser(CWD)
  const dropped = cut({
    type: 'stream_event',
    event: { type: 'message_stop' },
    abandoned_blocks: { api_message_id: 'resp_1', from_block_index: 0 },
  })
  assert.deepEqual(
    dropped.map((e) => e.type === 'notice' && e.kind),
    ['retry'],
  )
  const again = cut({ type: 'assistant', message: { id: 'resp_2', content: [{ type: 'text', text: '好' }] } })
  assert.equal(again[0].type, 'retry_ok')
  // 首块是占位的 redacted_thinking、被丢掉重发（摸底报告第 9 条）：不说成断流，同一对话只提示一次
  const gw = claudeParser(CWD)
  const redactedRound = () => {
    gw({ type: 'stream_event', event: { type: 'message_start', message: { id: 'r', usage: {} } } })
    gw({
      type: 'stream_event',
      event: { type: 'content_block_start', index: 0, content_block: { type: 'redacted_thinking', data: 'x' } },
    })
    return gw({ type: 'stream_event', event: { type: 'message_stop' }, abandoned_blocks: { from_block_index: 0 } })
  }
  const once = redactedRound()
  assert.match((once[0] as { text: string }).text, /思考内容 Claude Code 认不了.*关闭/)
  assert.deepEqual(redactedRound(), [], '第二次不再提示')
})

test('Codex app-server：网关把推理 delta 挂在回复条目上时思考不重复、正文不丢', async () => {
  const events: CliEvent[] = []
  const session = codexAppSession({
    cwd: CWD,
    input: '17*23',
    model: '',
    effort: 'high',
    permission: '',
    extraArgs: [],
    platform: 'linux',
    onEvent: (e) => events.push(e),
  })
  session.start({ write: () => {}, end: () => {} })
  const msg = { type: 'agentMessage', id: 'msg_1_item_0', text: '' }
  const n = (method: string, params: object) => ({ method, params: { threadId: 'thr', turnId: 'turn_1', ...params } })
  for (const m of [
    { id: 1, result: {} },
    { id: 2, result: { thread: { id: 'thr' } } },
    { id: 3, result: { turn: { id: 'turn_1' } } },
    n('item/started', { item: { type: 'reasoning', id: 'rs_1', summary: [], content: [] } }),
    n('item/started', { item: msg }),
    n('item/reasoning/summaryPartAdded', { itemId: msg.id, summaryIndex: 0 }),
    n('item/reasoning/summaryTextDelta', { itemId: msg.id, delta: '先算 17*20', summaryIndex: 0 }),
    n('item/reasoning/summaryTextDelta', { itemId: msg.id, delta: '，再加 17*3。', summaryIndex: 0 }),
    n('item/agentMessage/delta', { itemId: msg.id, delta: '391' }),
    n('item/completed', { item: { type: 'reasoning', id: 'rs_1', summary: ['先算 17*20，再加 17*3。'], content: [] } }),
    n('item/started', { item: { ...msg, text: '391' } }),
    n('item/completed', { item: { ...msg, text: '391' } }),
  ]) {
    session.handle(m)
    await tick()
  }
  const join = (type: string) =>
    events
      .filter((e) => e.type === type)
      .map((e) => (e as { text: string }).text)
      .join('')
  assert.equal(join('thinking'), '先算 17*20，再加 17*3。', '推理条目完成时不再整段重发')
  assert.equal(join('text_delta') + join('text'), '391', '重复的 item/started 不多出空段落')
  // 开始思考按一次新的模型请求计时：高强度时摘要要等想完才流，不能按「输出到一半」的短时限报没响应
  assert.equal(events.filter((e) => e.type === 'request_start').length, 1)
})

/** Codex 的 error 通知：willRetry 时 Codex 自己会重试（断流重连的 message 是「Reconnecting... n/m」，原因在 additionalDetails） */
const codexError = (message: string, willRetry = true, additionalDetails?: string) => ({
  method: 'error',
  params: { threadId: 'thr_codex_1', turnId: 'turn_1', willRetry, error: { message, additionalDetails } },
})

test('Codex app-server：推理摘要、命令、改文件、计划和累计用量；自动重试画成「正在重试」，接上后收口', async () => {
  const sent: any[] = []
  const events: CliEvent[] = []
  const session = codexAppSession({
    cwd: CWD,
    input: '修角标',
    model: '',
    effort: '',
    permission: '',
    extraArgs: [],
    platform: 'linux',
    onEvent: (e) => events.push(e),
  })
  session.start({ write: (s) => sent.push(JSON.parse(s)), end: () => {} })
  // 握手和开一轮是异步的：每处理一条消息让出一次，等下一步的请求发出去。
  // 一轮开始后 Codex 断流重连两次（willRetry）：不算失败，但要让用户看到，之后模型又出内容才算接上
  const why = 'stream disconnected before completion: 502 Bad Gateway'
  for (const m of fixture('codex-app.jsonl')) {
    session.handle(m)
    await tick()
    if (m.method === 'turn/started')
      for (const e of [codexError('Reconnecting... 1/5', true, why), codexError('Reconnecting... 2/5', true, why)]) {
        session.handle(e)
        await tick()
      }
  }
  const retries = events.filter((e) => e.type === 'notice' || e.type === 'retry_ok' || e.type === 'error')
  assert.deepEqual(
    retries.map((e) => [e.type, 'attempt' in e ? e.attempt : undefined]),
    [
      ['notice', 1],
      ['notice', 2],
      ['retry_ok', 2],
    ],
    '两次重试各一张卡，接上后只收口一次，不报错',
  )
  const notice = retries[1] as Extract<CliEvent, { type: 'notice' }>
  assert.equal(notice.kind, 'retry')
  assert.equal(notice.maxAttempts, 5)
  assert.match(notice.text, /502 Bad Gateway/, '真正的原因在 additionalDetails')
  assert.equal(retries[2].type === 'retry_ok' && retries[2].text, '第 2 次重试成功了，接着做。')
  // 收口在模型又出内容（推理条目开始）的那一刻，排在推理输出前面
  const okAt = events.indexOf(retries[2])
  // 推理条目开始时先报一次 request_start（只用来重新计时，不是内容），跳过它看下一条
  assert.equal(events.slice(okAt + 1).find((e) => e.type !== 'request_start')?.type, 'thinking')
  const s = summarize(events)
  // 握手：initialize → initialized → thread/start → turn/start
  assert.deepEqual(
    sent.map((m) => m.method),
    ['initialize', 'initialized', 'thread/start', 'turn/start'],
  )
  assert.equal(sent[3].params.threadId, 'thr_codex_1')
  assert.equal(s.session, 'thr_codex_1')
  assert.equal(s.text, '改好了：角标现在订阅购物车数量。')
  assert.equal(s.thinking, '**查找角标组件**\n\n看订阅方式')
  assert.deepEqual(
    s.tools.map((x) => [x.kind, x.label, x.detail]),
    [
      ['run', 'rg -n useCart src', ''],
      ['edit', 'src/CartBadge.tsx', '+2 -1'],
    ],
  )
  assert.deepEqual(s.files, [{ path: 'src/CartBadge.tsx', add: 2, del: 1 }])
  assert.deepEqual(
    s.todos.map((x) => x.status),
    ['done', 'running', 'pending'],
  )
  // 用量按累计值做差：重复推送同一个累计值不会算两遍
  assert.deepEqual(
    { input: s.usage.input, output: s.usage.output, read: s.usage.read },
    { input: 18500, output: 500, read: 15000 },
  )
  assert.equal(s.usage.context, 9800)
  assert.equal(s.usage.window, 272000)
  assert.deepEqual(s.results, [{ ok: true, error: undefined }])
  assert.equal(session.finished, true)
})

test('Codex 重试：出错前就在跑的命令继续输出不算接上；没有 n/m 时按次数数；不再重试的报错照旧失败；续接失败只在像会话没了时才标 thread not found', async () => {
  const events: CliEvent[] = []
  const session = codexAppSession({
    cwd: CWD,
    input: '跑测试',
    model: '',
    effort: '',
    permission: '',
    extraArgs: [],
    platform: 'linux',
    onEvent: (e) => events.push(e),
  })
  session.start({ write: () => {}, end: () => {} })
  // 握手到 turn/started 用录下的样本，后面换成重试期间的通知
  const head = fixture('codex-app.jsonl').slice(0, 4)
  const cmd = { type: 'commandExecution', id: 'c1', command: 'npm test', status: 'inProgress' }
  for (const m of [
    ...head,
    { method: 'item/started', params: { item: cmd } },
    codexError('rate limited 429'),
    // Codex 边读流边执行工具：重试期间这条命令还在输出、结束，模型请求并没有接上
    { method: 'item/commandExecution/outputDelta', params: { itemId: 'c1', delta: 'ok\n' } },
    {
      method: 'item/completed',
      params: { item: { ...cmd, aggregatedOutput: 'ok', exitCode: 0, status: 'completed' } },
    },
    codexError('rate limited 429'),
    codexError('stream disconnected', false),
    { method: 'turn/completed', params: { turn: { id: 'turn_1', status: 'failed', error: { message: 'x' } } } },
  ]) {
    session.handle(m)
    await tick()
  }
  assert.deepEqual(
    events
      .filter((e) => e.type === 'notice' || e.type === 'retry_ok' || e.type === 'error')
      .map((e) => [e.type, 'attempt' in e ? e.attempt : undefined]),
    [
      ['notice', 1],
      ['notice', 2],
      ['error', undefined],
    ],
  )
  assert.deepEqual(summarize(events).results, [{ ok: false, error: 'x' }])
  // thread/resume 失败：会话被清理了才带 thread not found（runner 据此丢会话重开），别的失败原样报，不能让对话白白重开
  for (const [why, gone] of [
    ['no rollout found for thread id thr_old', true],
    ['failed to load config: invalid sandbox mode', false],
  ] as const) {
    const out: CliEvent[] = []
    const resumed = codexAppSession({
      cwd: CWD,
      input: '接着做',
      model: '',
      effort: '',
      permission: '',
      extraArgs: [],
      platform: 'linux',
      resume: 'thr_old',
      onEvent: (e) => out.push(e),
    })
    resumed.start({ write: () => {}, end: () => {} })
    for (const m of [head[0], { id: 2, error: { message: why } }]) {
      resumed.handle(m)
      await tick()
    }
    const err = out.find((e) => e.type === 'error')
    assert.ok(err?.type === 'error', why)
    assert.equal(err.message.includes('thread not found'), gone, why)
    assert.ok(err.message.includes(why), '原始报错要带着')
  }
})

test('Codex 的补丁带改名：原来的和新的各报一行，新文件算这个对话改的', async () => {
  const files: unknown[] = []
  const rows: unknown[] = []
  const session = codexAppSession({
    cwd: CWD,
    input: '改名',
    model: '',
    effort: '',
    permission: '',
    extraArgs: [],
    platform: 'linux',
    onEvent: (e) => {
      if (e.type !== 'tool') return
      rows.push([e.tool.label, e.tool.detail])
      files.push(e.file)
    },
  })
  session.start({ write: () => {}, end: () => {} })
  const change = (kind: object) => ({ path: `${CWD}/src/old.ts`, kind, diff: '@@ -1 +1,2 @@\n-a\n+b\n+c\n' })
  const item = (id: string, kind: object) => ({
    method: 'item/completed',
    params: { item: { type: 'fileChange', id, status: 'completed', changes: [change(kind)] } },
  })
  for (const m of [
    ...fixture('codex-app.jsonl').slice(0, 4),
    item('f1', { type: 'update', move_path: `${CWD}/src/new.ts` }),
    item('f2', { type: 'update', move_path: null }),
  ]) {
    session.handle(m)
    await tick()
  }
  assert.deepEqual(rows, [
    ['src/old.ts', '改名为 src/new.ts'],
    ['src/new.ts', '+2 -1'],
    ['src/old.ts', '+2 -1'],
  ])
  assert.deepEqual(files, [
    { path: 'src/old.ts', add: 0, del: 0 },
    { path: 'src/new.ts', add: 2, del: 1 },
    { path: 'src/old.ts', add: 2, del: 1 },
  ])
})

test('Codex：命令外面包着的 shell 去掉，只显示真正的命令', () => {
  assert.equal(unwrapShell('/bin/bash -lc "npm test"'), 'npm test')
  assert.equal(unwrapShell(['bash', '-lc', 'ls -la']), 'ls -la')
  assert.equal(unwrapShell('"C:\\\\Windows\\\\System32\\\\cmd.exe" /c dir'), 'dir')
  assert.equal(unwrapShell('powershell.exe -NoProfile -Command "Get-ChildItem"'), 'Get-ChildItem')
})

test('Command Code：事件流的文字、思考、工具结果和用量', () => {
  const parse = commandCodeParser(CWD)
  const s = summarize(fixture('commandcode.jsonl').flatMap((o) => parse(o)))
  assert.equal(s.session, 'sess-cmdc-1')
  // 流式输出过的段落结束时补一个空行，和下一段分开；没流式的整段补上
  assert.equal(s.text, '我来改一下角标组件。\n\n测试还有一个没过。')
  assert.equal(s.thinking, '先找角标组件。')
  assert.deepEqual(
    s.tools.map((x) => [x.kind, x.label, x.detail, !!x.failed]),
    [
      ['read', 'src/CartBadge.tsx', '', false],
      ['edit', 'src/CartBadge.tsx', '+2 -1', false],
      ['run', 'npm test', '', true],
    ],
  )
  assert.equal(s.tools[2].output, '1 test failed')
  // inputTokens 已经含缓存（12000 ≥ 9000 + 1000）；第二次比缓存小，说明是不含缓存的口径，要加上
  assert.deepEqual(
    { input: s.usage.input, output: s.usage.output, read: s.usage.read, write: s.usage.write },
    { input: 12000 + 12200, output: 350, read: 21000, write: 1000 },
  )
  assert.deepEqual(s.results, [{ ok: true, error: undefined }])
})

test('Command Code：模型请求的耗时（有开始和结束才报，用来显示「等待模型」）', () => {
  const parse = commandCodeParser(CWD)
  const ms = fixture('commandcode.jsonl')
    .flatMap((o) => parse(o))
    .flatMap((e) => (e.type === 'model' ? [e.ms] : []))
  // 样本里第一次请求有开始和结束；第二次只有结束（没开始），不报耗时
  assert.equal(ms.length, 1)
  assert.ok(ms[0] >= 0)
})

test('配置文件写的 CLI：按配置拼参数', () => {
  // Command Code 也是配置文件写的：走常驻 RPC（带 --experimental --rpc），跳过确认换成专门的参数，没写 maxTurns 时用默认值
  assert.deepEqual(
    getCli('commandcode')!.buildArgs({ model: '', permission: 'yolo', extraArgs: [], resume: 's', fork: {} }),
    [
      '--experimental',
      '--rpc',
      '--skip-onboarding',
      '--trust',
      '--no-auto-update',
      '--dangerously-skip-permissions',
      '--resume',
      's',
      '--fork-session',
    ],
  )
})

test('Claude Code：跳过确认时也保留提问通道', () => {
  const def = getCli('claude')!
  const flagAfter = (args: string[], name: string) => args.slice(args.indexOf(name), args.indexOf(name) + 2)
  const bypass = def.buildArgs({ model: '', permission: 'bypassPermissions', extraArgs: [] })
  // 权限确认由 --dangerously-skip-permissions 跳过，但 --permission-prompt-tool 不能省：
  // 少了它 Claude Code 的工具列表里没有 AskUserQuestion，模型提问只能变成纯文本，卡片弹不出来
  assert.ok(bypass.includes('--dangerously-skip-permissions'))
  assert.deepEqual(flagAfter(bypass, '--permission-prompt-tool'), ['--permission-prompt-tool', 'stdio'])
  // 其它权限模式不变：显式传权限模式、不带跳过确认，同样带提问通道
  const edits = def.buildArgs({ model: '', permission: 'acceptEdits', extraArgs: [] })
  assert.deepEqual(flagAfter(edits, '--permission-mode'), ['--permission-mode', 'acceptEdits'])
  assert.deepEqual(flagAfter(edits, '--permission-prompt-tool'), ['--permission-prompt-tool', 'stdio'])
  assert.ok(!edits.includes('--dangerously-skip-permissions'))
})

test('Pi：按配置文件里的事件映射解析会话事件', () => {
  const parse = parserFor('pi', CWD)
  const s = summarize(fixture('pi-json.jsonl').flatMap((o) => parse(o)))
  assert.equal(s.session, '01a14e97-a046-7582-8d1a-98d858e416c5')
  // 用户消息、流式之外的整段消息都不重复算进回复
  assert.equal(s.text, 'Updating the note.Done: added a second line.')
  assert.equal(s.thinking, 'Need to read the file first.')
  assert.deepEqual(
    s.tools.map((x) => [x.kind, x.label, x.detail]),
    [
      ['read', 'notes.txt', ''],
      // Pi 的 edit 是 edits 数组，每处是 oldText / newText
      ['edit', 'notes.txt', '+2 -1'],
      ['run', 'cat missing.txt', ''],
    ],
  )
  assert.equal(s.tools[0].output, 'hello\n')
  assert.deepEqual(s.files, [{ path: 'notes.txt', add: 2, del: 1 }])
  assert.equal(s.tools[2].failed, true)
  assert.match(s.tools[2].output ?? '', /Command exited with code 1/)
  // 命令执行中的输出：Pi 的 partialResult 是累计快照，按快照发出来，面板能在窗口里实时看到
  const live = fixture('pi-json.jsonl')
    .flatMap((o) => parse(o))
    .filter((e) => e.type === 'tool_delta')
  // 第一条是空快照（Pi 的 partialResult 是 content: []）：也要发出去，接收方才能清掉上一段旧输出；后面才是真正的输出
  assert.deepEqual(live, [
    { type: 'tool_delta', id: 'call_bash', text: '', snapshot: true },
    { type: 'tool_delta', id: 'call_bash', text: 'cat: missing.txt: No such file or directory\n', snapshot: true },
  ])
  // Pi 的 usage.input 只是「未命中缓存的部分」，input 统一按「含缓存」记，所以这里要加上 read（2300 + 6300）
  assert.deepEqual(
    {
      input: s.usage.input,
      output: s.usage.output,
      read: s.usage.read,
      context: s.usage.context,
      model: s.usage.model,
    },
    { input: 8600, output: 120, read: 6300, context: 2310, model: 'claude-sonnet-4-6' },
  )
  assert.ok(s.usage.cost > 0, '费用按每条回复加起来')
  // agent_end 只是一个底层 agent 跑完了，后面可能还有重试、压缩或插话；这一轮以 agent_settled 结束（见 pi-rpc.test）
  assert.deepEqual(s.results, [])
})

test('Pi：命令调用标成还在执行，空快照也要发出去清掉旧输出', () => {
  const parse = parserFor('pi', CWD)
  const [start] = parse({
    type: 'tool_execution_start',
    toolName: 'bash',
    toolCallId: 'b1',
    args: { command: 'npm test' },
  })
  assert.equal(start.type, 'tool')
  // 不标 running 的话界面只认 tool.running，即使后面有增量也不会边跑边显示
  assert.equal((start as { tool: { running?: boolean } }).tool.running, true)
  // CLI 用空快照表示「现在没有输出了」：跳过的话接收方还留着上一段
  const snapshot = (text: string) =>
    parse({ type: 'tool_execution_update', toolName: 'bash', toolCallId: 'b1', partialResult: text })
  assert.deepEqual(snapshot('a\n'), [{ type: 'tool_delta', id: 'b1', text: 'a\n', snapshot: true }])
  assert.deepEqual(snapshot(''), [{ type: 'tool_delta', id: 'b1', text: '', snapshot: true }])
})

test('Pi：命令的退出码从 result.structuredContent.exit_code 取', () => {
  const parse = parserFor('pi', CWD)
  const end = (structuredContent?: Record<string, unknown>) =>
    parse({
      type: 'tool_execution_end',
      toolCallId: 'b1',
      toolName: 'bash',
      result: {
        content: [{ type: 'text', text: 'x' }],
        details: {},
        ...(structuredContent ? { structuredContent } : {}),
      },
      isError: true,
    }).find((e) => e.type === 'tool_result') as { exitCode?: number } | undefined
  assert.equal(end({ output: 'x', exit_code: 1 })?.exitCode, 1)
  // read / edit 的 structuredContent 里没有退出码：不写，免得导出报告里出现「退出码 0」
  assert.equal(end(undefined)?.exitCode, undefined)
})

/** messageStamp 用到的输出指纹：输出长度不变但内容变了也要算一次变化 */
test('消息指纹：输出等长替换也算变化（推送靠它判断要不要重发）', async () => {
  const { messageStamp } = await import('../../shared/task.ts')
  const msg = (output: string) => ({
    id: 'm1',
    role: 'agent' as const,
    agentId: '',
    step: '',
    text: '',
    tools: [{ kind: 'run' as const, label: 'npm test', detail: '', output }],
    at: '2026-01-01T00:00:00.000Z',
  })
  // 进度行边跑边刷新时长度常常不变，只有长度的话不会推送，界面就卡住不动
  assert.notEqual(messageStamp(msg('1 passed')), messageStamp(msg('2 passed')))
  assert.equal(messageStamp(msg('2 passed')), messageStamp(msg('2 passed')))
})

test('Pi：面板工具是裸名字，记成 MCP 调用，不当成子 Agent', () => {
  const parse = parserFor('pi', CWD)
  const ev = parse({ type: 'tool_execution_start', toolName: 'wait_agents', toolCallId: 'w1', args: { seconds: 50 } })
  const tool = ev.find((e) => e.type === 'tool')
  assert.ok(tool && tool.type === 'tool')
  assert.equal(tool.tool.kind, 'other')
  assert.equal(tool.tool.label, 'panel · wait_agents')
})

test('加载工具定义（ToolSearch / tool_search）显示成「查询 MCP 工具」，不按参数里的面板工具名显示', () => {
  const parse = claudeParser(CWD)
  const ev = parse({
    type: 'assistant',
    message: {
      id: 'm-ts',
      content: [
        {
          type: 'tool_use',
          id: 'ts1',
          name: 'ToolSearch',
          input: { query: 'select:mcp__panel__finish_child', max_results: 3 },
        },
      ],
    },
  })
  const tool = ev.find((e) => e.type === 'tool')
  assert.ok(tool && tool.type === 'tool')
  assert.equal(tool.tool.kind, 'search')
  assert.equal(tool.tool.name, '查询 MCP 工具')
  assert.equal(tool.tool.label, 'finish_child')

  const pi = parserFor('pi', CWD)
  const pev = pi({
    type: 'tool_execution_start',
    toolName: 'tool_search',
    toolCallId: 't1',
    args: { query: 'slack send' },
  })
  const ptool = pev.find((e) => e.type === 'tool')
  assert.ok(ptool && ptool.type === 'tool')
  assert.equal(ptool.tool.name, '查询 MCP 工具')
  assert.equal(ptool.tool.label, 'slack send')
})

test('带服务名前缀的面板工具也认得出：run_background 不能因为名字里有 run 被当成 CLI 自己的命令', () => {
  const parse = parserFor('pi', CWD)
  for (const name of ['panel_run_background', 'mcp__panel-1a2b__run_background', 'mcp_panel-1a2b_run_background']) {
    const ev = parse({
      type: 'tool_execution_start',
      toolName: name,
      toolCallId: name,
      args: { command: 'npx playwright install', name: '装浏览器' },
    })
    const tool = ev.find((e) => e.type === 'tool')
    assert.ok(tool && tool.type === 'tool', name)
    assert.equal(tool.tool.kind, 'other', name)
    assert.equal(tool.tool.label, 'panel · run_background', name)
  }
})

test('Pi：未命中的输入比命中的多时也加上缓存，工具参数只算速度，面板工具没接上要显示出来', () => {
  const parse = parserFor('pi', CWD)
  const usage = { input: 5000, output: 40, cacheRead: 1000, cacheWrite: 0, totalTokens: 6040, cost: { total: 0 } }
  const ev = parse({ type: 'message_end', message: { role: 'assistant', model: 'deepseek-flash', usage } })
  // Pi 的 usage.input 永远不含缓存：只靠「比缓存小才加」去猜，这一条会少记 1000，命中率就偏高
  assert.equal((ev.find((e) => e.type === 'usage') as { addInput?: number }).addInput, 6000)
  assert.deepEqual(
    parse({
      type: 'message_update',
      assistantMessageEvent: { type: 'toolcall_delta', contentIndex: 1, delta: '{"pa' },
    }),
    [{ type: 'gen', text: '{"pa' }],
  )
  const [notice] = parse({
    type: 'extension_ui_request',
    id: 'x',
    method: 'setStatus',
    statusKey: 'agent-panel-tools',
    statusText: 'HTTP 401: {}',
  })
  assert.equal(notice.type, 'notice')
  assert.equal((notice as { failed?: boolean }).failed, true)
  assert.match((notice as { text: string }).text, /面板的工具没接上（HTTP 401: \{\}）/)
  // 缺哪些工具只有扩展知道（它写在 error 里）：这里不确定到底丢了多少，不能统说「所有面板工具都不可用」，
  // 压缩轮只有提问工具、缺其余编排工具时照样能提问
  assert.doesNotMatch((notice as { text: string }).text, /所有面板工具都不可用/)
})

test('Pi：按配置文件拼参数（默认走 RPC）', () => {
  const def = getCli('pi')!
  assert.deepEqual(
    def.buildArgs({
      model: 'anthropic/claude-sonnet-4-6',
      effort: 'high',
      permission: 'readonly',
      extraArgs: ['--verbose'],
      resume: 'sess-1',
      systemPrompt: '你是审查员',
    }),
    [
      '--mode',
      'rpc',
      '--model',
      'anthropic/claude-sonnet-4-6',
      '--thinking',
      'high',
      '--tools',
      '+grep,+find,+ls',
      '--exclude-tools',
      'bash,powershell,edit,write',
      '--session',
      'sess-1',
      '--append-system-prompt',
      '你是审查员',
      '--verbose',
    ],
  )
  // 权限用「+工具」在默认工具上加、--exclude-tools 去掉，不写白名单：白名单会把面板桥接的工具（提问、编排）一起挡掉
  // 全部工具时补上 grep / find / ls（Pi 默认只有 read、bash、edit、write）；分叉用 --fork；对话标题用 --name
  assert.deepEqual(
    def.buildArgs({ model: '', permission: 'full', extraArgs: [], resume: 's', fork: {}, title: '修登录页' }),
    ['--mode', 'rpc', '--tools', '+grep,+find,+ls', '--name', '修登录页', '--fork', 's'],
  )
  assert.deepEqual(def.buildArgs({ model: '', permission: 'edit', extraArgs: [] }).slice(2), [
    '--tools',
    '+grep,+find,+ls',
    '--exclude-tools',
    'bash,powershell',
  ])
  // codemode 开关要并进同一个 --tools：Pi 有多个 --tools 时只认最后一个
  assert.deepEqual(
    def.buildArgs({ model: '', permission: 'edit', extraArgs: [], options: { codemode: true } }).slice(2),
    ['--tools', '+grep,+find,+ls,+codemode,+tool_search', '--exclude-tools', 'bash,powershell'],
  )
})

test('Pi：离线运行、codemode 默认开着（长时间缓存、关闭统计默认关），关掉离线就不加 PI_OFFLINE；去掉的联网搜索开关老设置里有也不再生效', () => {
  const env = (options: Record<string, boolean>) =>
    cliSettings(Settings.parse({ clis: { pi: { options } } }), 'pi').env.filter((e) => e.key === 'PI_OFFLINE')
  assert.deepEqual(env({}), [{ key: 'PI_OFFLINE', value: '1' }])
  assert.deepEqual(env({ offline: false }), [])
  const defaults = { offline: true, codemode: true, cacheRetention: false, noTelemetry: false }
  assert.deepEqual(cliSettings(Settings.parse({}), 'pi').options, defaults)
  // 面板不再自己做联网搜索（Pi 靠插件联网）：老设置里打开过的 webSearch 开关读出来直接忽略
  const old = cliSettings(Settings.parse({ clis: { pi: { options: { webSearch: true } } } }), 'pi')
  assert.deepEqual(old.options, defaults)
})

test('Pi：联网搜索插件的批量搜索、批量抓取也显示成网页搜索 / 打开网页，带上搜索词和网址', () => {
  const parse = parserFor('pi', CWD)
  const tool = (toolName: string, args: unknown) => {
    const ev = parse({ type: 'tool_execution_start', toolName, toolCallId: toolName, args })
    const t = ev.find((e) => e.type === 'tool')
    assert.ok(t && t.type === 'tool')
    return t.tool
  }
  assert.deepEqual(
    [tool('web_search', { query: 'vite 7' }).label, tool('web_search', { queries: ['vite 7', 'react 19'] }).label],
    ['vite 7', 'vite 7 · react 19'],
  )
  const fetched = tool('fetch_content', { urls: ['https://a.example/x', 'https://b.example/y'] })
  assert.equal(fetched.kind, 'web')
  assert.equal(fetched.label, 'https://a.example/x https://b.example/y')
  assert.equal(tool('fetch_content', { url: 'https://a.example/x' }).label, 'https://a.example/x')
})

test('Claude Code：默认关掉自带的自动记忆，定义自带的环境变量能被设置里的同名值覆盖、恢复默认后回到定义值', () => {
  const env = (options: Record<string, boolean>) =>
    cliSettings(Settings.parse({ clis: { claude: { options } } }), 'claude').env.filter(
      (e) => e.key === 'CLAUDE_CODE_DISABLE_AUTO_MEMORY',
    )
  assert.deepEqual(env({}), [{ key: 'CLAUDE_CODE_DISABLE_AUTO_MEMORY', value: '1' }])
  assert.deepEqual(env({ noAutoMemory: false }), [])

  // 定义自带的 env 走同一条合并规则：用户的同名值排在后面、覆盖定义值
  const defEnv = getCli('claude')?.env ?? {}
  const valueOf = (list: { key: string; value: string }[]) =>
    Object.fromEntries(
      cliSettings(Settings.parse({ clis: { claude: { env: list } } }), 'claude').env.map((e) => [e.key, e.value]),
    )
  assert.equal(valueOf([]).ENABLE_TOOL_SEARCH, defEnv.ENABLE_TOOL_SEARCH)
  const saved = mergeCliEnv([], { ENABLE_TOOL_SEARCH: 'true' })
  assert.equal(valueOf(saved).ENABLE_TOOL_SEARCH, 'true')

  // 设置页打开时按定义拆开：改过的默认键进「默认环境变量」，写回定义值等于没改、不存覆盖
  assert.deepEqual(splitCliEnv(defEnv, saved), { overrides: { ENABLE_TOOL_SEARCH: 'true' }, extra: [] })
  assert.deepEqual(splitCliEnv(defEnv, [{ key: 'ENABLE_TOOL_SEARCH', value: defEnv.ENABLE_TOOL_SEARCH ?? '' }]), {
    overrides: {},
    extra: [],
  })

  // 恢复默认 = 删掉这条覆盖；自由编辑区里手写的默认键并到覆盖里，同一个键不会存两条
  assert.equal(valueOf(mergeCliEnv([], {})).ENABLE_TOOL_SEARCH, defEnv.ENABLE_TOOL_SEARCH)
  assert.deepEqual(
    mergeCliEnv(
      [
        { key: 'MY_VAR', value: '1' },
        { key: 'ENABLE_TOOL_SEARCH', value: 'from-text' },
      ],
      { ENABLE_TOOL_SEARCH: 'true' },
    ),
    [
      { key: 'MY_VAR', value: '1' },
      { key: 'ENABLE_TOOL_SEARCH', value: 'true' },
    ],
  )

  // 已有的重复键按实际启动顺序处理：最后一个同名键生效，最后一项等于默认值时前面的覆盖要清掉
  assert.deepEqual(
    splitCliEnv({ A: '1' }, [
      { key: 'A', value: '9' },
      { key: 'A', value: '1' },
    ]),
    { overrides: {}, extra: [] },
  )
  assert.deepEqual(
    splitCliEnv({ A: '1' }, [
      { key: 'A', value: '1' },
      { key: 'A', value: '9' },
    ]),
    { overrides: { A: '9' }, extra: [] },
  )
  assert.deepEqual(
    splitCliEnv({}, [
      { key: 'X', value: '1' },
      { key: 'X', value: '2' },
    ]),
    { overrides: {}, extra: [{ key: 'X', value: '2' }] },
  )
  assert.deepEqual(
    mergeCliEnv(
      [
        { key: 'X', value: '1' },
        { key: 'X', value: '2' },
      ],
      {},
    ),
    [{ key: 'X', value: '2' }],
  )

  // 自由编辑区逐字输入时只解析、不改文本：默认键的值同步到上面的行，其余行原样留下
  assert.deepEqual(readCliEnvText(defEnv, 'MY_VAR=1\nENABLE_TOOL_SEARCH=true'), {
    values: { ENABLE_TOOL_SEARCH: 'true' },
    kept: ['MY_VAR=1'],
  })
  // 最后一个同名键生效；未写完的行、注释、值里的 = 都原样保留
  assert.deepEqual(
    readCliEnvText(defEnv, 'ENABLE_TOOL_SEARCH=true\nENABLE_TOOL_SEARCH=false\n# note\nENABLE_TOOL_SEARCH'),
    {
      values: { ENABLE_TOOL_SEARCH: 'false' },
      kept: ['# note', 'ENABLE_TOOL_SEARCH'],
    },
  )
  assert.deepEqual(readCliEnvText(defEnv, 'MY_VAR=a=b'), { values: {}, kept: ['MY_VAR=a=b'] })
})

test('Pi 的重试事件：带上次数和原因，重试成功后算恢复而不是失败', () => {
  const parse = parserFor('pi', CWD)
  // 每次重试都要能看出第几次、总共几次、因为什么失败（事后统计「总是失败」靠这几个字段）
  assert.deepEqual(
    parse({ type: 'auto_retry_start', attempt: 2, maxAttempts: 3, delayMs: 4000, errorMessage: '502 Bad Gateway' }),
    [
      {
        type: 'notice',
        kind: 'retry',
        attempt: 2,
        maxAttempts: 3,
        error: '502 Bad Gateway',
        text: '模型请求失败，4 秒后第 2/3 次重试：502 Bad Gateway',
        failed: false,
      },
    ],
  )
  assert.deepEqual(parse({ type: 'auto_retry_end', success: false, attempt: 3, finalError: 'Connection closed.' }), [
    {
      type: 'notice',
      kind: 'retry_failed',
      attempt: 3,
      error: 'Connection closed.',
      text: '自动重试 3 次后仍然失败：Connection closed.',
      failed: true,
    },
  ])
  // 重试成功是独立事件：不进提示列表，runner 用它把前面那张「正在重试」收成已恢复
  assert.deepEqual(parse({ type: 'auto_retry_end', success: true, attempt: 1 }), [
    { type: 'retry_ok', attempt: 1, text: '第 1 次重试成功了，接着做。' },
  ])
})

test('Claude Code：CLI 定义里登记了类别的工具名都按类别解析，不落到 other（Windows 的 PowerShell 是跑命令）', () => {
  // 用户 2026-11-05 报：Windows 上 PowerShell 工具被记成 other，收尾自检数不到动作、放它停在「我再确认一下」
  const names = getCli('claude')!.hooks!.toolNames
  const kinds: Record<string, string[]> = { shell: ['run'], edit: ['edit'], read: ['read', 'search'] }
  for (const [cat, list] of Object.entries(names))
    for (const name of list) {
      const ev = claudeParser(CWD)({
        type: 'assistant',
        message: { id: `m-${name}`, content: [{ type: 'tool_use', id: name, name, input: { command: 'git status' } }] },
      })
      const tool = ev.find((e) => e.type === 'tool')
      assert.ok(tool && tool.type === 'tool', name)
      assert.ok(kinds[cat]?.includes(tool.tool.kind), `${name} 解析成了 ${tool.tool.kind}`)
    }
  assert.ok(names.shell.includes('PowerShell'))
})

test('读文件带行范围时卡片写「第 a–b 行」：同一文件分段读不再像重复读了两次', () => {
  const parse = claudeParser(CWD)
  const read = (input: Record<string, unknown>, id: string) =>
    summarize(
      parse({
        type: 'assistant',
        message: {
          id: `m-${id}`,
          content: [{ type: 'tool_use', id, name: 'Read', input: { file_path: `${CWD}/a.cpp`, ...input } }],
        },
      }),
    ).tools[0]?.detail
  assert.equal(read({ offset: 140, limit: 80 }, 'r1'), '第 140–219 行')
  assert.equal(read({ offset: 17 }, 'r2'), '从第 17 行')
  assert.equal(read({ limit: 120 }, 'r3'), '前 120 行')
  assert.equal(read({}, 'r4'), '')
})
