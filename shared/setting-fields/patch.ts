/**
 * 全局设置只提交改动的字段（`PATCH /settings`，契约在 shared/api-contract/catalog.ts）。合并和算差前后端共用这一份：
 * 服务端拿最新的一份合并，页面拿「上次存好的」和「现在填的」算差。
 *
 * 以前每处都拿页面手上的整份加上自己的改动提交，开着两个标签页时，旧的那一页随便存一项就把另一页刚改的改回去。
 *
 * 合并规则照 JSON Merge Patch（RFC 7396），对所有字段都一样，没有例外：
 * - **对象按键逐层合并**，没提到的键不动：`{ appearance: { fontSize: 15 } }` 不碰字体；`clis`、`grantRemember`
 *   这类「id → 配置」的表也是，`{ clis: { codex: { enabled: false } } }` 只改 Codex 的这一项；
 * - **数组和单个值整个替换**：`apis`、`cliOrder`、`githubSources`、`quotaResume.order`、`clis.*.env` 都要给完整的新列表；
 * - **`null` 是去掉这个键**：表里去掉一条，「只存改过的项」的样式里就是恢复默认；固定的字段去掉后由 schema 补回默认值。
 *   所以设置里不能有拿 null 当正常值的字段。
 */
import { z } from 'zod'
import { t } from '../i18n.ts'
import { Settings } from '../settings-schema.ts'

type Patch<T> = T extends readonly unknown[] ? T : T extends object ? { [K in keyof T]?: Patch<T[K]> | null } : T

/**
 * 不从这里改的：插件的开关和参数走 `PUT /plugins/:id`（要跟着装、停、清内容），默认值的迁移版本由服务端自己记。
 */
const NOT_PATCHABLE = ['plugins', 'defaultsVersion'] as const

export type SettingsPatch = Patch<Omit<Settings, (typeof NOT_PATCHABLE)[number]>>

const PATCHABLE = new Set(Object.keys(Settings.shape).filter((k) => !(NOT_PATCHABLE as readonly string[]).includes(k))) // 模块状态：常量，加载后不改

/** 能不能经 PATCH 改这个顶层字段 */
export const canPatch = (key: string) => PATCHABLE.has(key)

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)

/**
 * 请求体：只查顶层字段认不认得，值在合并之后按整份 Settings 校验（单独校验一小段时 zod 会把没给的字段都补上默认值，
 * 分不清是「没提到」还是「改成默认值」）。不认得的字段报错，不悄悄忽略：不然界面显示存好了其实没存
 */
export const SettingsPatch = z.record(z.string(), z.unknown()).superRefine((v, ctx) => {
  const bad = Object.keys(v).filter((k) => !canPatch(k))
  if (bad.length)
    ctx.addIssue({ code: 'custom', message: t('没有这些设置，或者不能从这里改：{keys}', { keys: bad.join('、') }) })
}) as unknown as z.ZodType<SettingsPatch>

/** 把改动合进一份数据，规则见文件开头；不改传进来的对象 */
export function mergePatch(base: unknown, patch: unknown): unknown {
  if (!isObj(patch)) return patch
  const out: Record<string, unknown> = isObj(base) ? { ...base } : {}
  for (const [k, v] of Object.entries(patch)) {
    if (v === undefined) continue
    if (v === null) delete out[k]
    else out[k] = mergePatch(out[k], v)
  }
  return out
}

/** 内容一样（不看键的先后）；值是 undefined 的键当作没有，和存成 JSON 后一致 */
export function sameValue(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((x, i) => sameValue(x, b[i]))
  if (!isObj(a) || !isObj(b)) return false
  return [...new Set([...Object.keys(a), ...Object.keys(b)])].every((k) => sameValue(a[k], b[k]))
}

/** 从 from 变成 to 要提交的改动：mergePatch(from, 它) 就是 to；一样时是空对象 */
export function diffPatch(from: object, to: object): Record<string, unknown> {
  const a = from as Record<string, unknown>
  const b = to as Record<string, unknown>
  const out: Record<string, unknown> = {}
  for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
    const [x, y] = [a[k], b[k]]
    if (sameValue(x, y)) continue
    out[k] = y === undefined ? null : isObj(x) && isObj(y) ? diffPatch(x, y) : y
  }
  return out
}
