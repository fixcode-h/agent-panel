/**
 * 假的供应商接口（Anthropic 协议，流式）：测面板不起 CLI、直接问接口的那条路（server/oneshot）。
 * 起标题、「AI 创建」的回答和假 CLI 一样；提示词里带 FAKE_API_FAIL 回 402，带 FAKE_API_SLOW 先等着、直到对方断开。
 * reply(提示词) 可以自己给回答（异步也行，拿它卡住某一次）；返回 undefined 的照上面的来，抛错就回 402
 */
import http from 'node:http'
import { assistText, titleFor } from '../fake-cli/oneshot-replies.mjs'

export async function startFakeApi(reply) {
  /** 收到的请求：路径、请求体、提示词 */
  const hits = []
  const server = http.createServer(async (req, res) => {
    let raw = ''
    for await (const c of req) raw += c
    const body = JSON.parse(raw)
    const input = body.messages.at(-1).content
    hits.push({ url: req.url, body, input })
    if (input.includes('FAKE_API_FAIL'))
      return res.writeHead(402).end(JSON.stringify({ error: { message: '余额不足 FAKE' } }))
    let own
    try {
      own = await reply?.(input)
    } catch (e) {
      return res.writeHead(402).end(JSON.stringify({ error: { message: e.message } }))
    }
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    const send = (x) => res.write(`event: ${x.type}\ndata: ${JSON.stringify(x)}\n\n`)
    send({ type: 'message_start', message: { usage: { input_tokens: 100, output_tokens: 1 } } })
    send({ type: 'content_block_delta', delta: { type: 'thinking_delta', thinking: '想一想' } })
    if (input.includes('FAKE_API_SLOW')) return
    const title = titleFor(input)
    const text = own ?? (title === null ? assistText(input) : `「${title}·接口」`)
    for (let i = 0; i < text.length; i += 20)
      send({ type: 'content_block_delta', delta: { type: 'text_delta', text: text.slice(i, i + 20) } })
    send({ type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 50 } })
    send({ type: 'message_stop' })
    res.end()
  })
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok))
  const stop = () => {
    server.closeAllConnections()
    server.close()
  }
  /** 设置里的一家供应商（apis 的一条），地址指向这个假接口 */
  const provider = {
    id: 'fake-api',
    name: '假供应商',
    protocol: 'anthropic',
    baseUrl: `http://127.0.0.1:${server.address().port}`,
    apiKey: 'sk-xxxx',
    models: ['fake-big', 'fake-small'],
  }
  return { hits, stop, provider }
}
