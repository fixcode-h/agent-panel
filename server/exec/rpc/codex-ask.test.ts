/**
 * Codex 向用户要输入（request_user_input、MCP elicitation）换成面板提问卡、回答再换回 Codex 的格式。
 * 运行：npm run test:unit
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import { codexAsk, elicitationAsk, userInputAsk } from './codex-ask.ts'

test('request_user_input：问题带选项，回答按问题 id 交回，拒绝交空答案', () => {
  const q = userInputAsk({
    questions: [
      {
        id: 'scope',
        header: '范围',
        question: '改哪些文件？',
        options: [
          { label: '只改 A', description: '' },
          { label: '全改', description: '' },
        ],
      },
      { id: 'why', header: '原因', question: '为什么？', options: null },
    ],
  })
  assert.equal(q.ask.title, '改哪些文件？')
  assert.deepEqual(q.ask.options, ['只改 A', '全改'])
  assert.equal(q.ask.questions?.length, 2)
  assert.deepEqual(q.answer({ allow: true, answers: ['全改', '赶时间'] }), {
    answers: { scope: { answers: ['全改'] }, why: { answers: ['赶时间'] } },
  })
  assert.deepEqual(q.answer({ allow: false }), { answers: { scope: { answers: [] }, why: { answers: [] } } })
  // 「提问」关着时面板自动作答的那句话要交到模型手里
  assert.deepEqual(q.answer({ allow: false, message: '问题没交给用户，自己定' }), {
    answers: { scope: { answers: ['问题没交给用户，自己定'] }, why: { answers: [] } },
  })
})

test('elicitation：表单字段换成问题，枚举按显示名找回原值、数字布尔按类型转', () => {
  const q = elicitationAsk({
    serverName: 'deploy',
    message: '选择发布环境',
    mode: 'form',
    requestedSchema: {
      type: 'object',
      properties: {
        env: {
          type: 'string',
          oneOf: [
            { const: 'prod', title: '正式' },
            { const: 'test', title: '测试' },
          ],
        },
        count: { type: 'integer', title: '实例数' },
        force: { type: 'boolean' },
      },
    },
  })
  assert.equal(q.ask.title, '选择发布环境')
  assert.deepEqual(q.ask.options, ['正式', '测试'])
  assert.deepEqual(q.answer({ allow: true, answers: ['测试', '3.7', '是'] }), {
    action: 'accept',
    content: { env: 'test', count: 3, force: true },
    _meta: null,
  })
  assert.deepEqual(q.answer({ allow: false }), { action: 'decline', content: null, _meta: null })
})

test('elicitation：没有字段时是一次确认，url 模式点「已完成」才 accept', () => {
  const c = elicitationAsk({
    serverName: 's',
    message: '',
    mode: 'form',
    requestedSchema: { type: 'object', properties: {} },
  })
  assert.deepEqual(c.ask.options, ['同意', '不同意'])
  assert.equal((c.answer({ allow: true, answer: '同意' }) as any).action, 'accept')
  assert.equal((c.answer({ allow: true, answer: '不同意' }) as any).action, 'decline')
  const u = elicitationAsk({ serverName: 's', message: '去登录', mode: 'url', url: 'https://example.com/login' })
  assert.match(u.ask.detail ?? '', /example\.com/)
  assert.equal((u.answer({ allow: true, answer: '已完成' }) as any).action, 'accept')
  assert.equal((u.answer({ allow: true, answer: '取消' }) as any).action, 'cancel')
})

// 形状照 Codex 0.179 app-server 实际发来的请求（0.129、0.150、0.163 相同）
test('运行 MCP 工具的确认是授权不是提问：「提问」关着也不会被自动答成不同意', () => {
  const q = codexAsk('mcpServer/elicitation/request', {
    serverName: 'panel',
    mode: 'form',
    _meta: {
      codex_approval_kind: 'mcp_tool_call',
      persist: ['session', 'always'],
      tool_name: 'find',
      tool_description: 'x',
      tool_params: { action: 'text', query: ['a'] },
      tool_params_display: [],
    },
    message: 'Allow the panel MCP server to run tool "find"?',
    requestedSchema: { type: 'object', properties: {} },
  })
  assert.ok(q)
  assert.equal(q.ask.kind, 'tool')
  assert.equal(q.ask.title, '使用工具：mcp__panel__find')
  assert.match(q.ask.rule ?? '', /mcp__panel__find:text/)
  assert.deepEqual(q.answer({ allow: true }), { action: 'accept', content: {}, _meta: null })
  assert.deepEqual(q.answer({ allow: false }), { action: 'decline', content: null, _meta: null })
  // 别的 elicitation 还是提问
  assert.equal(codexAsk('mcpServer/elicitation/request', { serverName: 's', message: '确认？' })?.ask.kind, 'question')
})
