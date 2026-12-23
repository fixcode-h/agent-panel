/**
 * 设置里的密钥（API 的密钥、CLI 环境变量里的令牌）交给页面时只露末四位，保存时把没改过的换回原文。
 * 遮的格式和「哪一项对哪一项」前后端共用这一份；哪些环境变量算密钥由服务端定（server/secrets/settings.ts）。
 *
 * 遮过的写成 `••••1234`，和原文放在同一个字段里：填没填、换没换，页面照常看这个字段就行，不用另带一份标记。
 * 圆点不能出现在 HTTP 头里，真的密钥不会长这样
 */
import type { ApiConfig } from '../accounts.ts'
import type { Settings } from '../settings-schema.ts'

const MASK = '••••'
/** 露末几位 */
const TAIL = 4

/** 是遮过的，不是原文 */
export const isMasked = (v: string) => v.startsWith(MASK)

/** 遮过的那串露出来的末四位；太短的不露，是空串 */
export const maskedTail = (v: string) => (isMasked(v) ? v.slice(MASK.length) : '')

/** 只留末四位；空的还是空的（没填），已经遮过的原样返回 */
export function maskSecret(v: string): string {
  const s = v.trim()
  if (!s || isMasked(s)) return s
  // 太短的露四位就等于露了一半
  return MASK + (s.length > 8 ? s.slice(-TAIL) : '')
}

type WithSecrets = Pick<Settings, 'apis' | 'clis'>
type EnvVar = { key: string; value: string }
/** 密钥在哪：哪个 API，或者哪个 CLI 的哪个环境变量（env 是一起交上来的那几个，认改名要用） */
export type SecretAt =
  { api: Pick<ApiConfig, 'id' | 'name' | 'baseUrl'> } | { cli: string; key: string; env: readonly EnvVar[] }

/** 把每一处可能是密钥的值过一遍 fn，返回新的一份 */
export function mapSecrets<T extends WithSecrets>(s: T, fn: (value: string, at: SecretAt) => string): T {
  return {
    ...s,
    apis: s.apis.map((a) => ({ ...a, apiKey: fn(a.apiKey, { api: a }) })),
    clis: Object.fromEntries(
      Object.entries(s.clis).map(([cli, c]) => [
        cli,
        { ...c, env: c.env.map((e) => ({ ...e, value: fn(e.value, { cli, key: e.key, env: c.env }) })) },
      ]),
    ),
  }
}

/**
 * 遮过的 value 在 known 里对应哪个值：API 按 id；环境变量按名字，名字对上了末四位却不一样的有两种：
 * 别的变量改名、对调过来的（它原来那个名字上已经不是这一把）用那一把；别处刚换过、这一页还是旧的，以存着的为准
 */
export function knownSecret(known: WithSecrets, value: string, at: SecretAt): string | undefined {
  // 圆点后面多出来的是用户接着敲的，不是遮过的样子：当成没改会悄悄丢掉他敲的
  if (maskedTail(value).length > TAIL) return undefined
  if ('api' in at) return known.apis.find((x) => x.id === at.api.id)?.apiKey
  const env = known.clis[at.cli]?.env ?? []
  const same = env.find((e) => e.key === at.key)
  if (same && maskSecret(same.value) === value) return same.value
  const alike = env.filter((e) => maskSecret(e.value) === value)
  const moved = alike.find((e) => !at.env.some((x) => x.key === e.key && x.value === value))
  return (moved ?? same ?? alike[0])?.value
}

/** 存着密钥的框里，敲到多长就当成换新的（多半是粘贴的） */
const REPLACE_MIN = 8
/**
 * 存着密钥的框里敲的字算不算「换成新的」：设置停手就存，敲一个字又删掉，原来那把就没了，网页上也没有原文能改回去。
 * 所以短的先不算，等离开输入框（left）再说
 */
export const replacesSecret = (typed: string, left = false) => typed.trim().length >= (left ? 1 : REPLACE_MIN)
