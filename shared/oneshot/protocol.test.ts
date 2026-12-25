/** 直连接口：三种协议的地址、请求和流式解析。运行：npm run test:unit */
import assert from 'node:assert/strict'
import test from 'node:test'
import { directParser, directRequest, directUrl, type DirectEvent } from './protocol.ts'
import type { ApiProtocol } from '../accounts.ts'

const api = (protocol: ApiProtocol, baseUrl: string) => ({
  protocol,
  baseUrl,
  apiKey: 'your-api-key',
  authHeader: 'x-api-key' as const,
})

/** 把一段流按给定长度切碎了喂进去：真实的网络块会从半行中间断开 */
function run(protocol: ApiProtocol, stream: string, size = 7) {
  const p = directParser(protocol)
  const out: DirectEvent[] = []
  for (let i = 0; i < stream.length; i += size) out.push(...p.push(stream.slice(i, i + size)))
  out.push(...p.end())
  const pick = (type: 'text' | 'thinking') => out.flatMap((e) => (e.type === type ? [e.text] : [])).join('')
  return {
    text: pick('text'),
    thinking: pick('thinking'),
    usage: out.flatMap((e) => (e.type === 'usage' ? [e.usage] : [])).at(-1),
    stop: out.flatMap((e) => (e.type === 'stop' ? [e.stop] : [])).at(-1),
    error: out.flatMap((e) => (e.type === 'error' ? [e.message] : [])).at(-1),
  }
}
const sse = (...rows: unknown[]) =>
  rows.map((r) => `data: ${typeof r === 'string' ? r : JSON.stringify(r)}\n\n`).join('')

test('地址：带版本段的直接接路径，没带的补 /v1；留空用厂家默认', () => {
  assert.equal(
    directUrl(api('anthropic', 'https://api.deepseek.com/anthropic')),
    'https://api.deepseek.com/anthropic/v1/messages',
  )
  assert.equal(directUrl(api('anthropic', 'https://relay.example.com/v1/')), 'https://relay.example.com/v1/messages')
  assert.equal(
    directUrl(api('openai-chat', 'https://open.bigmodel.cn/api/paas/v4')),
    'https://open.bigmodel.cn/api/paas/v4/chat/completions',
  )
  assert.equal(
    directUrl(api('openai-chat', 'https://relay.example.com')),
    'https://relay.example.com/v1/chat/completions',
  )
  assert.equal(directUrl({ ...api('openai-responses', ''), name: 'OpenAI' }), 'https://api.openai.com/v1/responses')
  assert.equal(directUrl(api('openai-chat', '')), '')
})

test('请求：密钥只在请求头里；三种协议各自的字段', () => {
  const o = { model: 'm', prompt: '你好', system: '只回一行', maxOutput: 100 }
  const a = directRequest(api('anthropic', 'https://a.example.com'), o)
  assert.equal(a.headers['x-api-key'], 'your-api-key')
  assert.equal(a.headers.authorization, undefined)
  assert.equal(a.body.system, '只回一行')
  assert.equal(a.body.max_tokens, 100)
  const bearer = directRequest({ ...api('anthropic', 'https://a.example.com'), authHeader: 'bearer' }, o)
  assert.equal(bearer.headers.authorization, 'Bearer your-api-key')
  const r = directRequest(api('openai-responses', 'https://a.example.com/v1'), o)
  assert.deepEqual([r.body.instructions, r.body.input, r.body.store], ['只回一行', '你好', false])
  const c = directRequest(api('openai-chat', 'https://a.example.com/v1'), { ...o, system: undefined })
  assert.deepEqual(c.body.messages, [{ role: 'user', content: '你好' }])
  for (const x of [a, r, c, bearer]) assert.ok(!JSON.stringify([x.url, x.body]).includes('your-api-key'))
})

test('不用想的活：登记过的厂家关掉思考；换了地址的、没登记的不加字段，免得网关报错', () => {
  const o = { model: 'm', prompt: '你好', maxOutput: 100, noThink: true }
  const ds = (protocol: ApiProtocol, baseUrl = '') => ({ ...api(protocol, baseUrl), name: 'DeepSeek' })
  const thinking = (a: Parameters<typeof directRequest>[0], x = o) => directRequest(a, x).body.thinking
  assert.deepEqual(thinking(ds('anthropic')), { type: 'disabled' })
  assert.deepEqual(thinking(ds('openai-chat')), { type: 'disabled' })
  assert.equal(thinking(ds('anthropic'), { ...o, noThink: false }), undefined)
  assert.equal(thinking(ds('anthropic', 'https://relay.example.com')), undefined)
  assert.equal(thinking({ ...api('openai-chat', 'https://relay.example.com'), name: '自建' }), undefined)
})

test('Anthropic：思考、正文、用量（输入加回缓存）、停止原因', () => {
  const s =
    'event: message_start\n' +
    sse(
      {
        type: 'message_start',
        message: { usage: { input_tokens: 10, cache_read_input_tokens: 90, output_tokens: 1 } },
      },
      { type: 'content_block_delta', delta: { type: 'thinking_delta', thinking: '想' } },
      { type: 'content_block_delta', delta: { type: 'text_delta', text: '标' } },
      { type: 'content_block_delta', delta: { type: 'text_delta', text: '题' } },
      { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 20 } },
      { type: 'message_stop' },
    )
  const r = run('anthropic', s)
  assert.deepEqual(r, {
    text: '标题',
    thinking: '想',
    usage: { inputTokens: 100, outputTokens: 20, cacheReadTokens: 90, cacheWriteTokens: 0 },
    stop: 'end',
    error: undefined,
  })
  assert.equal(run('anthropic', sse({ type: 'error', error: { type: 'overloaded_error', message: '忙' } })).error, '忙')
})

test('Responses：正文、思考摘要、到上限', () => {
  const r = run(
    'openai-responses',
    sse(
      { type: 'response.reasoning_summary_text.delta', delta: '想' },
      { type: 'response.output_text.delta', delta: '半句' },
      {
        type: 'response.incomplete',
        response: {
          status: 'incomplete',
          incomplete_details: { reason: 'max_output_tokens' },
          usage: { input_tokens: 5, output_tokens: 6, input_tokens_details: { cached_tokens: 2 } },
        },
      },
    ),
  )
  assert.deepEqual([r.text, r.thinking, r.stop, r.usage?.cacheReadTokens], ['半句', '想', 'length', 2])
  assert.equal(
    run('openai-responses', sse({ type: 'response.failed', response: { error: { message: '坏了' } } })).error,
    '坏了',
  )
})

test('Chat：DeepSeek 的思考和缓存字段；最后一块只有用量', () => {
  const r = run(
    'openai-chat',
    sse(
      { choices: [{ delta: { role: 'assistant', content: '' } }] },
      { choices: [{ delta: { reasoning_content: '想' } }] },
      { choices: [{ delta: { content: '好' } }] },
      { choices: [{ delta: {}, finish_reason: 'stop' }] },
      { choices: [], usage: { prompt_tokens: 100, completion_tokens: 7, prompt_cache_hit_tokens: 64 } },
      '[DONE]',
    ),
    1000,
  )
  assert.deepEqual(r, {
    text: '好',
    thinking: '想',
    usage: { inputTokens: 100, outputTokens: 7, cacheReadTokens: 64, cacheWriteTokens: 0 },
    stop: 'end',
    error: undefined,
  })
})

test('网关不按流式返回、整份给 JSON 的也认；流断了没有停止原因', () => {
  const whole = JSON.stringify(
    {
      choices: [{ message: { content: '整份' }, finish_reason: 'length' }],
      usage: { prompt_tokens: 1, completion_tokens: 2 },
    },
    null,
    2,
  )
  const r = run('openai-chat', whole)
  assert.deepEqual([r.text, r.stop, r.usage?.outputTokens], ['整份', 'length', 2])
  assert.equal(
    run(
      'anthropic',
      JSON.stringify({ type: 'message', content: [{ type: 'text', text: '整份' }], stop_reason: 'end_turn' }),
    ).text,
    '整份',
  )
  assert.equal(run('openai-chat', sse({ choices: [{ delta: { content: '半' } }] })).stop, undefined)
  // 有的网关不给停止原因，但用 [DONE] 说了发完；给过停止原因的不能被它盖掉
  assert.equal(run('openai-chat', sse({ choices: [{ delta: { content: '完' } }] }, '[DONE]')).stop, 'end')
  assert.equal(run('openai-chat', sse({ choices: [{ finish_reason: 'length' }] }, '[DONE]')).stop, 'length')
  assert.equal(run('openai-chat', JSON.stringify({ error: { message: '没有这个模型' } })).error, '没有这个模型')
})
