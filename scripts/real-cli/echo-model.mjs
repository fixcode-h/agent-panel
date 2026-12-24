/**
 * 真实 CLI 的验证用：把每个请求原样记进 log（jsonl）、只回一句「ok」的模型接口。
 * 看的是 CLI 发给模型的到底是什么（系统提示词、工具定义、历史消息），不看模型怎么答。
 * 同时认 Anthropic Messages（Claude Code、Pi）和 OpenAI Responses（Codex），都只实现流式回一段文字或调一次工具。
 *
 * 要它回别的时传 reply(body)，返回这几项里要换的，不返回就照旧：
 *   input 这次报的输入 token（核对上下文到多少会压缩）；
 *   tool { name, input, namespace } 改成调一次工具（namespace 只有 Codex 的 MCP 工具用，新模型见 codeMode）；
 *   status 直接按这个状态码报错（error 是错误说明）
 */
import { appendFileSync } from 'node:fs'
import http from 'node:http'
import zlib from 'node:zlib'

const DEFAULTS = { input: 5000, output: 5 }

function anthropic(ev, { model }, id, r) {
  const usage = {
    input_tokens: r.input,
    output_tokens: 1,
    cache_read_input_tokens: 0,
    cache_creation_input_tokens: 0,
  }
  const message = { id: `msg_${id}`, type: 'message', role: 'assistant', model, content: [], stop_reason: null }
  ev('message_start', { message: { ...message, stop_sequence: null, usage } })
  const [block, delta] = r.tool
    ? [
        { type: 'tool_use', id: `toolu_${id}`, name: r.tool.name, input: {} },
        { type: 'input_json_delta', partial_json: JSON.stringify(r.tool.input) },
      ]
    : [
        { type: 'text', text: '' },
        { type: 'text_delta', text: `ok ${id}` },
      ]
  ev('content_block_start', { index: 0, content_block: block })
  ev('content_block_delta', { index: 0, delta })
  ev('content_block_stop', { index: 0 })
  ev('message_delta', {
    delta: { stop_reason: r.tool ? 'tool_use' : 'end_turn', stop_sequence: null },
    usage: { output_tokens: r.output },
  })
  ev('message_stop', {})
}

function responses(ev, body, id, r) {
  const item = r.tool
    ? { ...toolCall(body, r.tool), call_id: `call_${id}` }
    : { type: 'message', role: 'assistant', id: `msg_${id}`, content: [{ type: 'output_text', text: `ok ${id}` }] }
  ev('response.created', { response: { id: `resp_${id}` } })
  ev('response.output_item.done', { output_index: 0, item })
  ev('response.completed', {
    response: {
      id: `resp_${id}`,
      output: [item],
      usage: {
        input_tokens: r.input,
        input_tokens_details: { cached_tokens: 0 },
        output_tokens: r.output,
        output_tokens_details: { reasoning_tokens: 0 },
        total_tokens: r.input + r.output,
      },
    },
  })
}

/**
 * Codex 的 gpt-5.6 以后走「代码模式」：请求的 tools 是空的，只在 input 的 additional_tools 里给一个 exec，
 * 别的工具都在它里面用 JS 调
 */
const codeMode = (body) => (body.input ?? []).some((m) => m.type === 'additional_tools')
const toolCall = (body, t) => {
  if (codeMode(body))
    return { type: 'custom_tool_call', name: 'exec', input: `text(await tools.${t.name}(${JSON.stringify(t.input)}))` }
  // 搜工具不是普通的函数调用，由 Codex 自己执行；搜到的工具按「命名空间 + 名字」调
  if (t.name === 'tool_search') return { type: 'tool_search_call', execution: 'client', arguments: t.input }
  const ns = t.namespace && { namespace: t.namespace }
  return { type: 'function_call', name: t.name, ...ns, arguments: JSON.stringify(t.input) }
}

/** CLI 发来的请求体可能压缩过（Codex 用 zstd） */
function unpack(buf, encoding) {
  if (encoding === 'gzip') return zlib.gunzipSync(buf)
  if (encoding === 'zstd') return zlib.zstdDecompressSync(buf)
  return buf
}

export async function startEchoModel({ log, reply }) {
  let n = 0
  const server = http.createServer((req, res) => {
    const chunks = []
    req.on('data', (d) => chunks.push(d))
    req.on('end', () => {
      const send =
        req.method !== 'POST'
          ? undefined
          : /\/messages(\?|$)/.test(req.url)
            ? anthropic
            : /\/responses(\?|$)/.test(req.url)
              ? responses
              : undefined
      if (!send) {
        res.writeHead(404, { 'content-type': 'application/json' })
        return res.end('{"error":{"type":"not_found_error","message":"只有 messages 和 responses"}}')
      }
      const body = JSON.parse(unpack(Buffer.concat(chunks), req.headers['content-encoding']).toString('utf8'))
      appendFileSync(log, `${JSON.stringify({ url: req.url, body })}\n`)
      const r = { ...DEFAULTS, ...reply?.(body) }
      if (r.status) {
        res.writeHead(r.status, { 'content-type': 'application/json' })
        return res.end(JSON.stringify({ type: 'error', error: { type: 'invalid_request_error', message: r.error } }))
      }
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' })
      const ev = (type, data) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`)
      send(ev, body, `${process.pid}_${++n}`, r)
      res.end()
    })
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  return { port: server.address().port, close: () => void (server.closeAllConnections(), server.close()) }
}
