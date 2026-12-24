/** 设置页「测试连接」：用一个模型真的发一次最小的请求，确认地址、密钥、模型都对 */
import type { ApiConfig, ApiProtocol } from '../../shared/accounts.ts'
import { missingKey } from '../../shared/cli/api-vendors.ts'
import { t } from '../../shared/i18n.ts'
import { directRequest, directUrl } from '../../shared/oneshot/protocol.ts'
import { apiErrorDetail, apiFetch, jsonBody } from './client.ts'

/** 只为确认这个模型能通，不花额度；16 是 OpenAI 的 Responses 接口允许的最小值，再小它直接报 400 */
const PROBE_PROMPT = 'ping'
const PROBE_MAX_TOKENS = 16
/** 探针比列模型慢（要等模型真的回一个 token），给宽一点但仍有限，不无限等 */
const PROBE_TIMEOUT_MS = 60_000

/** 探针的输入：只用到列模型和发一个小请求要的字段；模型名只在报错里出现，不写日志 */
export type ApiProbeInput = Pick<ApiConfig, 'protocol' | 'baseUrl' | 'apiKey' | 'authHeader'> & {
  name?: string
  model: string
}

/**
 * 用一个模型真的发一次最小的推理请求，确认这个模型是通的。
 * 成功返回实际用到的模型名；失败把上游的真实状态码和原因原文带出来，不重试、不吞错误。
 * 密钥只放在请求头里，错误文案只用固定文案和接口给的原因，不把密钥拼进去。
 */
export async function probeApiModel(api: ApiProbeInput, timeoutMs = PROBE_TIMEOUT_MS): Promise<{ model: string }> {
  if (!directUrl(api)) throw new Error(t('先填接口地址'))
  if (missingKey(api)) throw new Error(t('先填密钥'))
  const model = api.model.trim()
  if (!model) throw new Error(t('先选一个模型'))

  // 地址和请求头和直连问答是同一份；整份返回就行，不用流
  const req = directRequest(api, { model, prompt: PROBE_PROMPT, maxOutput: PROBE_MAX_TOKENS })
  const { stream, stream_options, ...body } = req.body
  /** 超时时上游可能还没回，也可能先回了 200、正文迟迟不吐：两处都要认，不能当成「内容不对」 */
  const failed = (e: Error): never => {
    if (e.name === 'TimeoutError')
      throw new Error(t('模型 {model} 在 {seconds} 秒内没有响应', { model, seconds: String(timeoutMs / 1000) }))
    throw new Error(t('连不上接口：{error}', { error: e.message }))
  }
  const res = await apiFetch(req.url, {
    method: 'POST',
    headers: req.headers,
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
  }).catch(failed)
  const text = await res.text().catch(failed)
  if (!res.ok)
    throw new Error(
      t('接口返回 {status}：{detail}', {
        status: String(res.status),
        detail: apiErrorDetail(text, res.statusText),
      }),
    )
  // 有的接口出错也回 200：把原因当正文回来时同样算不通
  if (!looksLikeAnswer(api.protocol, text))
    throw new Error(t('接口返回的内容不是模型回复：{detail}', { detail: text.slice(0, 200) }))
  return { model }
}

/** 回复里真的有一段模型输出才算通 */
function looksLikeAnswer(protocol: ApiProtocol, text: string) {
  const body = jsonBody(text)
  if (protocol === 'anthropic') return Array.isArray(body?.content)
  if (protocol === 'openai-responses') return !!body?.output
  return Array.isArray(body?.choices)
}
