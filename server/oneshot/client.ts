/**
 * 直连模型接口的网络部分：带代理地发请求、一段一段收流、超时和停止、把失败说清楚。
 * 请求怎么拼、流怎么解析是纯函数，在 shared/oneshot/protocol.ts；用谁、记账、占名额在 ./index.ts。
 *
 * 失败就返回原因，不重发、不换路：同一段提示词发两遍要花两份钱，用户还看不出来
 */
import {
  directParser,
  directRequest,
  type DirectApi,
  type DirectEvent,
  type DirectStop,
} from '../../shared/oneshot/protocol.ts'
import { t } from '../../shared/i18n.ts'
import type { TokenTotals } from '../../shared/usage.ts'
import { netFetch, netReason } from '../net.ts'

/**
 * 给供应商的接口发请求（问答、测试连接、测速、读模型列表、查余额都走它）：按面板的代理设置走，本机地址直连。
 * 超时用 signal 给，原样抛 TimeoutError；连不上抛的只有原因，前面那句「连不上接口」由调用方写。
 * netFetch 自己的报错不能直接给用户：它是给 GitHub 用的，会教人「访问不了 GitHub 时填代理」
 */
export async function apiFetch(url: string, init: RequestInit): Promise<Response> {
  try {
    // 花钱的请求（POST）只发一次；读模型列表、查余额的再问一遍也没关系
    return await netFetch(url, { ...init, once: init.method === 'POST' })
  } catch (e) {
    const cause = ((e as Error).cause ?? e) as Error
    if (cause.name === 'TimeoutError') throw cause
    throw new Error(netReason(cause), { cause })
  }
}

/** 从接口回的错误里取一句能看的说明：兼容各家的 error.message / error / message 写法；传正文文本时先解析 */
export function apiErrorDetail(bodyOrText: unknown, statusText: string) {
  const body = typeof bodyOrText === 'string' ? jsonBody(bodyOrText) : (bodyOrText as any)
  // 不是 JSON：网关直接回一句话的照抄；回一整页 HTML 的没法看，用状态文本
  if (body === undefined && typeof bodyOrText === 'string' && !/^\s*(?:<|$)/.test(bodyOrText))
    return bodyOrText.trim().slice(0, 200)
  // error 是对象但没有 message 时（如 {error:{type:'invalid_request_error'}}）不能直接 String()，
  // 那样会输出 [object Object]；退到 type / code，都没有就只用状态文本
  const raw = body?.error?.message ?? body?.error ?? body?.message
  const detail =
    raw === undefined || raw === null
      ? statusText
      : typeof raw === 'string'
        ? raw
        : (raw?.message ?? raw?.type ?? raw?.code ?? statusText)
  return String(detail ?? statusText).slice(0, 200)
}

/** 正文解成 JSON；不是 JSON 时给 undefined（有的接口出错回的是 HTML 或空正文） */
export function jsonBody(text: string): any {
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}

/** 有的网关把收到的密钥原样写回报错里：换掉再给用户看、写日志。太短的不像密钥，换了会把正常文字打碎 */
export const hideKey = (text: string, key: string) =>
  key.trim().length >= 6 ? text.replaceAll(key.trim(), '***') : text

/** 设置页的几个请求（测试连接、读模型列表、查余额）失败时抛的话，同样先去掉密钥 */
export const hidingKey = <T>(api: { apiKey: string }, run: Promise<T>): Promise<T> =>
  run.catch((e: Error) => {
    throw new Error(hideKey(e.message, api.apiKey))
  })

export interface DirectAsk {
  /** 接口认的模型名（不带 CLI 的 provider 前缀） */
  model: string
  prompt: string
  system?: string
  maxOutput: number
  /** 不用想的活：厂家登记过怎么关思考的就关掉 */
  noThink?: boolean
  /** 整个请求最多多久（毫秒），0 不限：接口 5 分钟一个字都不发时 Node 自己会断开 */
  timeoutMs: number
  signal?: AbortSignal
  onEvent?: (e: Extract<DirectEvent, { type: 'text' | 'thinking' }>) => void
}

export interface DirectAnswer {
  /** 收到的正文；失败时是断开前收到的那部分 */
  text: string
  /** 没答完的原因（已经去掉密钥） */
  error?: string
  /** 用户停的，不是出错 */
  stopped?: boolean
  /** 接口报的用量；失败的那次只要报了也有，钱已经花了 */
  usage?: TokenTotals
}

/** 接口自己停下来的几种情况里，哪些不算答完 */
function stopProblem(stop: DirectStop, text: string): string {
  if (stop === 'filter') return t('回答被供应商的内容审核拦下了')
  if (stop === 'length')
    return text.trim()
      ? t('写到输出上限还没写完，可以换一个模型，或在「模型」里把最大输出调大')
      : t('想得太久，到输出上限了还没写到正文，可以换一个模型，或在「模型」里把最大输出调大')
  if (!stop) return t('接口没有说完就断开了')
  return text.trim() ? '' : t('接口没有返回正文')
}

/** 问一次：流式收，边收边交给 onEvent。一切失败都写在返回的 error 里，不抛 */
export async function askDirect(api: DirectApi, o: DirectAsk): Promise<DirectAnswer> {
  const req = directRequest(api, o)
  if (!req.url) return { text: '', error: t('先填接口地址') }
  const late = o.timeoutMs ? AbortSignal.timeout(o.timeoutMs) : undefined
  const signal = AbortSignal.any([late, o.signal].filter((s): s is AbortSignal => !!s))
  const out: DirectAnswer = { text: '' }
  const fail = (error: string): DirectAnswer => ({ ...out, error: hideKey(error, api.apiKey) })
  let stop: DirectStop = ''
  let said = ''
  const take = (events: DirectEvent[]) => {
    for (const e of events) {
      if (e.type === 'usage') out.usage = e.usage
      else if (e.type === 'stop') stop = e.stop
      else if (e.type === 'error') said ||= e.message
      else {
        if (e.type === 'text') out.text += e.text
        o.onEvent?.(e)
      }
    }
  }
  let connected = false
  try {
    const res = await apiFetch(req.url, {
      method: 'POST',
      headers: req.headers,
      body: JSON.stringify(req.body),
      signal,
    })
    connected = true
    if (!res.ok) {
      const detail = apiErrorDetail(await res.text(), res.statusText) || t('没有更多信息')
      return fail(t('接口返回 {status}：{detail}', { status: String(res.status), detail }))
    }
    const parser = directParser(api.protocol)
    const dec = new TextDecoder()
    for await (const chunk of (res.body ?? []) as AsyncIterable<Uint8Array>)
      take(parser.push(dec.decode(chunk, { stream: true })))
    take(parser.push(dec.decode()))
    take(parser.end())
  } catch (e) {
    if (o.signal?.aborted) return { ...out, stopped: true, error: t('已停止') }
    if (late?.aborted) return fail(t('超过 {n} 分钟没有完成，已停止', { n: o.timeoutMs / 60_000 }))
    return fail(
      connected
        ? t('接口说到一半断开了：{error}', { error: netReason(e) })
        : t('连不上接口：{error}', { error: (e as Error).message }),
    )
  }
  const problem = said ? t('接口报错：{error}', { error: said }) : stopProblem(stop, out.text)
  return problem ? fail(problem) : out
}
