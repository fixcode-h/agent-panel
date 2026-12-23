/**
 * 真实 CLI 的验证用：把每个请求原样记进 log（jsonl）、只回一句「ok」的模型接口。
 * 看的是 CLI 发给模型的到底是什么（系统提示词、工具定义、历史消息），不看模型怎么答。
 * 同时认 Anthropic Messages（Claude Code、Pi）和 OpenAI Responses（Codex），都只实现流式回一段文字。
 */
import { appendFileSync } from 'node:fs'
import http from 'node:http'
import zlib from 'node:zlib'

const USAGE = { input: 5000, output: 5 }

function anthropic(ev, model, id) {
  const usage = {
    input_tokens: USAGE.input,
    output_tokens: 1,
    cache_read_input_tokens: 0,
    cache_creation_input_tokens: 0,
  }
  const message = { id: `msg_${id}`, type: 'message', role: 'assistant', model, content: [], stop_reason: null }
  ev('message_start', { message: { ...message, stop_sequence: null, usage } })
  ev('content_block_start', { index: 0, content_block: { type: 'text', text: '' } })
  ev('content_block_delta', { index: 0, delta: { type: 'text_delta', text: `ok ${id}` } })
  ev('content_block_stop', { index: 0 })
  ev('message_delta', {
    delta: { stop_reason: 'end_turn', stop_sequence: null },
    usage: { output_tokens: USAGE.output },
  })
  ev('message_stop', {})
}

function responses(ev, _model, id) {
  const item = {
    type: 'message',
    role: 'assistant',
    id: `msg_${id}`,
    content: [{ type: 'output_text', text: `ok ${id}` }],
  }
  ev('response.created', { response: { id: `resp_${id}` } })
  ev('response.output_item.done', { output_index: 0, item })
  ev('response.completed', {
    response: {
      id: `resp_${id}`,
      output: [item],
      usage: {
        input_tokens: USAGE.input,
        input_tokens_details: { cached_tokens: 0 },
        output_tokens: USAGE.output,
        output_tokens_details: { reasoning_tokens: 0 },
        total_tokens: USAGE.input + USAGE.output,
      },
    },
  })
}

/** CLI 发来的请求体可能压缩过（Codex 用 zstd） */
function unpack(buf, encoding) {
  if (encoding === 'gzip') return zlib.gunzipSync(buf)
  if (encoding === 'zstd') return zlib.zstdDecompressSync(buf)
  return buf
}

export async function startEchoModel({ log }) {
  let n = 0
  const server = http.createServer((req, res) => {
    const chunks = []
    req.on('data', (d) => chunks.push(d))
    req.on('end', () => {
      const reply =
        req.method !== 'POST'
          ? undefined
          : /\/messages(\?|$)/.test(req.url)
            ? anthropic
            : /\/responses(\?|$)/.test(req.url)
              ? responses
              : undefined
      if (!reply) {
        res.writeHead(404, { 'content-type': 'application/json' })
        return res.end('{"error":{"type":"not_found_error","message":"只有 messages 和 responses"}}')
      }
      const body = JSON.parse(unpack(Buffer.concat(chunks), req.headers['content-encoding']).toString('utf8'))
      appendFileSync(log, `${JSON.stringify({ url: req.url, body })}\n`)
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' })
      const ev = (type, data) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`)
      reply(ev, body.model, `${process.pid}_${++n}`)
      res.end()
    })
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  return { port: server.address().port, close: () => void (server.closeAllConnections(), server.close()) }
}
