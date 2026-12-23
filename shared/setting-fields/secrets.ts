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

/** 是遮过的，不是原文 */
export const isMasked = (v: string) => v.startsWith(MASK)

/** 遮过的那串露出来的末四位；太短的不露，是空串 */
export const maskedTail = (v: string) => (isMasked(v) ? v.slice(MASK.length) : '')

/** 只留末四位；空的还是空的（没填），已经遮过的原样返回 */
export function maskSecret(v: string): string {
  const s = v.trim()
  if (!s || isMasked(s)) return s
  // 太短的露四位就等于露了一半
  return MASK + (s.length > 8 ? s.slice(-4) : '')
}

type WithSecrets = Pick<Settings, 'apis' | 'clis'>
/** 密钥在哪：哪个 API，或者哪个 CLI 的哪个环境变量 */
export type SecretAt = { api: Pick<ApiConfig, 'id' | 'name' | 'baseUrl'> } | { cli: string; key: string }

/** 把每一处可能是密钥的值过一遍 fn，返回新的一份 */
export function mapSecrets<T extends WithSecrets>(s: T, fn: (value: string, at: SecretAt) => string): T {
  return {
    ...s,
    apis: s.apis.map((a) => ({ ...a, apiKey: fn(a.apiKey, { api: a }) })),
    clis: Object.fromEntries(
      Object.entries(s.clis).map(([cli, c]) => [
        cli,
        { ...c, env: c.env.map((e) => ({ ...e, value: fn(e.value, { cli, key: e.key }) })) },
      ]),
    ),
  }
}

/** 遮过的 value 在 known 里对应哪个值：API 按 id；环境变量按名字，改了名字的按末四位在同一个 CLI 里找 */
export function knownSecret(known: WithSecrets, value: string, at: SecretAt): string | undefined {
  if ('api' in at) return known.apis.find((x) => x.id === at.api.id)?.apiKey
  const env = known.clis[at.cli]?.env ?? []
  return (env.find((e) => e.key === at.key) ?? env.find((e) => maskSecret(e.value) === value))?.value
}
