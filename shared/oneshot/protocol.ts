/**
 * 直连模型接口的三种协议：拼请求、解析流式返回。纯函数，不碰网络（发请求在 server/oneshot/client.ts）。
 * 设置页的「测试连接」「测速」也用这里的地址和请求头，一份写法
 *
 * 只做一次问答：一段系统说明 + 一段提示词，不带工具、不续会话。思考用模型自己的默认，noThink 的在厂家登记过写法时关掉
 */
import type { ApiConfig, ApiProtocol } from '../accounts.ts'
import { ANTHROPIC_VERSION, apiBaseUrl, noThinkBody } from '../cli/api-vendors.ts'
import type { TokenTotals } from '../usage.ts'

/** 发请求要用到的几项；apiKey 只进请求头，不进地址、不进日志和报错 */
export type DirectApi = Pick<ApiConfig, 'protocol' | 'baseUrl' | 'apiKey' | 'authHeader'> & { name?: string }

export interface DirectRequest {
  url: string
  headers: Record<string, string>
  body: Record<string, unknown>
}

const PATHS: Record<ApiProtocol, string> = {
  anthropic: '/messages',
  'openai-responses': '/responses',
  'openai-chat': '/chat/completions',
}

/**
 * 接口的完整地址。地址末尾已经带版本段的（`/v1`、智谱的 `/v4`、火山的 `/v3`、千帆的 `/v2`）直接接路径，没带的补 `/v1`；
 * 一律补 `/v1` 的话这三家会拼成 `/v4/v1/chat/completions`，报 404
 */
export function directUrl(api: Pick<DirectApi, 'protocol' | 'baseUrl' | 'name'>) {
  const base = apiBaseUrl(api).replace(/\/+$/, '')
  if (!base) return ''
  return `${base}${/\/v\d+(?:beta)?$/i.test(base) ? '' : '/v1'}${PATHS[api.protocol]}`
}

export function directHeaders(api: Pick<DirectApi, 'protocol' | 'apiKey' | 'authHeader'>): Record<string, string> {
  const key = api.apiKey.trim()
  const auth: Record<string, string> =
    api.protocol === 'anthropic' && api.authHeader !== 'bearer'
      ? { 'x-api-key': key }
      : { authorization: `Bearer ${key}` }
  return {
    'content-type': 'application/json',
    ...(api.protocol === 'anthropic' && { 'anthropic-version': ANTHROPIC_VERSION }),
    ...auth,
  }
}

/** 拼一次流式问答。model 传接口认的模型名（不带 CLI 的 provider 前缀） */
export function directRequest(
  api: DirectApi,
  o: { model: string; prompt: string; system?: string; maxOutput: number; noThink?: boolean },
): DirectRequest {
  const { model, prompt, system, maxOutput } = o
  const think = o.noThink ? noThinkBody(api) : {}
  const at = { url: directUrl(api), headers: directHeaders(api) }
  if (api.protocol === 'anthropic')
    return {
      ...at,
      body: {
        model,
        max_tokens: maxOutput,
        stream: true,
        ...(system && { system }),
        messages: [{ role: 'user', content: prompt }],
        ...think,
      },
    }
  if (api.protocol === 'openai-responses')
    return {
      ...at,
      // store 关掉：OpenAI 默认把每次问答存 30 天，这里不需要续
      body: {
        model,
        max_output_tokens: maxOutput,
        stream: true,
        store: false,
        ...(system && { instructions: system }),
        input: prompt,
        ...think,
      },
    }
  return {
    ...at,
    body: {
      model,
      max_tokens: maxOutput,
      stream: true,
      // 不加这一项 OpenAI 协议的流里没有用量
      stream_options: { include_usage: true },
      messages: [...(system ? [{ role: 'system', content: system }] : []), { role: 'user', content: prompt }],
      ...think,
    },
  }
}

/** 停下来的原因：end 正常写完；length 到了输出上限；filter 被内容审核拦下；空是流断了没给原因 */
export type DirectStop = '' | 'end' | 'length' | 'filter'

/** 流里解析出来的一小步；usage 是到目前为止的累计，后面的盖掉前面的 */
export type DirectEvent =
  | { type: 'text'; text: string }
  | { type: 'thinking'; text: string }
  | { type: 'usage'; usage: TokenTotals }
  | { type: 'stop'; stop: Exclude<DirectStop, ''> }
  /** 接口在流里报的错（HTTP 状态是 200） */
  | { type: 'error'; message: string }

type Obj = Record<string, unknown>
const obj = (x: unknown): Obj => (x && typeof x === 'object' && !Array.isArray(x) ? (x as Obj) : {})
const num = (x: unknown) => (typeof x === 'number' && Number.isFinite(x) && x > 0 ? x : 0)
const str = (x: unknown) => (typeof x === 'string' ? x : '')
const first = (x: unknown) => obj(Array.isArray(x) ? x[0] : undefined)

/** 报错里的原因：各家的写法不一样，取得到哪个算哪个 */
const errorOf = (x: unknown) => {
  const e = obj(x)
  return str(x) || str(e.message) || str(obj(e.error).message) || str(e.type) || JSON.stringify(x ?? '').slice(0, 300)
}

/** Anthropic 的 input_tokens 不含缓存，面板的口径是含：加回来。流里分两次给，缺的那几项沿用前一次的 */
function anthropicUsage(u: Obj, prev: TokenTotals | undefined): TokenTotals {
  const read = 'cache_read_input_tokens' in u ? num(u.cache_read_input_tokens) : (prev?.cacheReadTokens ?? 0)
  const write = 'cache_creation_input_tokens' in u ? num(u.cache_creation_input_tokens) : (prev?.cacheWriteTokens ?? 0)
  const miss = prev ? prev.inputTokens - prev.cacheReadTokens - prev.cacheWriteTokens : 0
  return {
    inputTokens: ('input_tokens' in u ? num(u.input_tokens) : miss) + read + write,
    outputTokens: 'output_tokens' in u ? num(u.output_tokens) : (prev?.outputTokens ?? 0),
    cacheReadTokens: read,
    cacheWriteTokens: write,
  }
}

const responsesUsage = (u: Obj): TokenTotals => ({
  inputTokens: num(u.input_tokens),
  outputTokens: num(u.output_tokens),
  cacheReadTokens: num(obj(u.input_tokens_details).cached_tokens),
  cacheWriteTokens: 0,
})

/** 缓存命中：OpenAI 写在 prompt_tokens_details，DeepSeek 写成 prompt_cache_hit_tokens */
const chatUsage = (u: Obj): TokenTotals => ({
  inputTokens: num(u.prompt_tokens),
  outputTokens: num(u.completion_tokens),
  cacheReadTokens: num(obj(u.prompt_tokens_details).cached_tokens) || num(u.prompt_cache_hit_tokens),
  cacheWriteTokens: 0,
})

const STOPS: Record<string, Exclude<DirectStop, ''>> = {
  end_turn: 'end',
  stop_sequence: 'end',
  stop: 'end',
  completed: 'end',
  max_tokens: 'length',
  max_output_tokens: 'length',
  length: 'length',
  refusal: 'filter',
  content_filter: 'filter',
  sensitive: 'filter',
}
const stopEvent = (x: unknown): DirectEvent[] => (str(x) ? [{ type: 'stop', stop: STOPS[str(x)] ?? 'end' }] : [])
const say = (type: 'text' | 'thinking', x: unknown): DirectEvent[] => (str(x) ? [{ type, text: str(x) }] : [])

type Read = (data: Obj, usage: TokenTotals | undefined) => DirectEvent[]

const readAnthropic: Read = (d, prev) => {
  if (d.type === 'error') return [{ type: 'error', message: errorOf(d.error) }]
  if (d.type === 'message_start') return [{ type: 'usage', usage: anthropicUsage(obj(obj(d.message).usage), prev) }]
  if (d.type === 'content_block_delta') {
    const x = obj(d.delta)
    return [...say('thinking', x.thinking), ...say('text', x.text)]
  }
  if (d.type === 'message_delta')
    return [
      ...(d.usage ? [{ type: 'usage' as const, usage: anthropicUsage(obj(d.usage), prev) }] : []),
      ...stopEvent(obj(d.delta).stop_reason),
    ]
  // 网关没按流式返回、整份给的
  if (d.type === 'message' && Array.isArray(d.content))
    return [
      ...d.content.flatMap((b) => [...say('thinking', obj(b).thinking), ...say('text', obj(b).text)]),
      { type: 'usage', usage: anthropicUsage(obj(d.usage), undefined) },
      ...stopEvent(d.stop_reason),
    ]
  return d.error ? [{ type: 'error', message: errorOf(d.error) }] : []
}

const responsesEnd = (r: Obj): DirectEvent[] => [
  ...(r.usage ? [{ type: 'usage' as const, usage: responsesUsage(obj(r.usage)) }] : []),
  ...stopEvent(str(obj(r.incomplete_details).reason) || str(r.status) || 'completed'),
]

const readResponses: Read = (d) => {
  const type = str(d.type)
  if (type === 'error') return [{ type: 'error', message: errorOf(d.error ?? d.message) }]
  if (type === 'response.failed') return [{ type: 'error', message: errorOf(obj(d.response).error) }]
  if (type === 'response.output_text.delta') return say('text', d.delta)
  if (/^response\.reasoning(_summary)?_text\.delta$/.test(type)) return say('thinking', d.delta)
  if (type === 'response.completed' || type === 'response.incomplete') return responsesEnd(obj(d.response))
  if (Array.isArray(d.output))
    return [
      ...d.output.flatMap((o) =>
        obj(o).type === 'message' ? ((obj(o).content as unknown[]) ?? []).flatMap((c) => say('text', obj(c).text)) : [],
      ),
      ...responsesEnd(d),
    ]
  return !type && d.error ? [{ type: 'error', message: errorOf(d.error) }] : []
}

const readChat: Read = (d) => {
  if (d.error) return [{ type: 'error', message: errorOf(d.error) }]
  const c = first(d.choices)
  const x = obj(c.delta ?? c.message)
  return [
    ...say('thinking', x.reasoning_content ?? x.reasoning),
    ...say('text', x.content),
    ...(d.usage ? [{ type: 'usage' as const, usage: chatUsage(obj(d.usage)) }] : []),
    ...stopEvent(c.finish_reason),
  ]
}

const READ: Record<ApiProtocol, Read> = {
  anthropic: readAnthropic,
  'openai-responses': readResponses,
  'openai-chat': readChat,
}

/**
 * 解析流式返回：一块一块喂进去（可能从半行、半个字中间断开，解码由调用方用流式 TextDecoder 做），吐出能认的事件。
 * 收完调一次 end()：最后一行可能没有换行；网关不按流式返回、整份给 JSON 的也在这时认
 */
export function directParser(protocol: ApiProtocol) {
  const read = READ[protocol]
  let buf = ''
  let raw = ''
  let sse = false
  let usage: TokenTotals | undefined
  let stopped = false
  const feed = (json: string): DirectEvent[] => {
    // 有的网关不给停止原因，只用这一行说「发完了」：当成正常写完，不然会被当成说到一半断了
    if (json === '[DONE]') return stopped ? [] : [{ type: 'stop', stop: 'end' }]
    if (!json) return []
    let data: unknown
    try {
      data = JSON.parse(json)
    } catch {
      // 半截或不是 JSON 的行（有的网关插心跳文字）：跳过，真断了由「没有停止原因」体现
      return []
    }
    const events = read(obj(data), usage)
    for (const e of events) {
      if (e.type === 'usage') usage = e.usage
      else if (e.type === 'stop') stopped = true
    }
    return events
  }
  const line = (l: string) => {
    if (!l.startsWith('data:')) return []
    sse = true
    raw = ''
    return feed(l.slice(5).trim())
  }
  return {
    push(chunk: string): DirectEvent[] {
      buf += chunk
      // 整份 JSON 的情况要留着原文；认出是 SSE 之后就不留了
      if (!sse) raw += chunk
      const lines = buf.split(/\r?\n/)
      buf = lines.pop() ?? ''
      return lines.flatMap(line)
    },
    end(): DirectEvent[] {
      const rest = line(buf.trim())
      buf = ''
      return sse ? rest : feed(raw.trim())
    },
  }
}
