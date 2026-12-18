import type { Settings } from '@shared/schema'
import {
  INT_SETTING_KEYS,
  PLAIN_SETTING_KEYS,
  intCheck,
  type IntSetting,
  type PlainSetting,
} from '@shared/setting-fields/general'

/**
 * 「常规」页的表单草稿（从 pages/SettingsPage.tsx 挪出）。有哪些项、数字项的范围登记在 shared/setting-fields/general.ts，这里只按登记推。
 * 数字项存输入框里的原文：填错时输入框照样显示用户敲的字，保存时这一项沿用原值（见 generalValues）。
 * 草稿放在设置页上而不是「常规」分区里：切到别的页再回来，没填完的输入还在，自动保存也要读它。
 */
export type GeneralDraft = Record<IntSetting, string> & Pick<Settings, PlainSetting>

const pick = <K extends string, V>(keys: readonly K[], value: (k: K) => V) =>
  Object.fromEntries(keys.map((k) => [k, value(k)])) as Record<K, V>

export const toGeneralDraft = (initial: Settings): GeneralDraft => ({
  ...pick(INT_SETTING_KEYS, (k) => String(initial[k])),
  ...(pick(PLAIN_SETTING_KEYS, (k) => initial[k]) as Pick<Settings, PlainSetting>),
})

/** 「常规」页每个数字项是否填对：输入框标红和保存时取值都看它 */
export const generalChecks = (g: GeneralDraft) => pick(INT_SETTING_KEYS, (k) => intCheck(k, g[k]))

export type GeneralChecks = ReturnType<typeof generalChecks>

/** 草稿里这些项要保存的值：数字项填错的沿用原值，其余原样（名字去掉两头空白） */
export const generalValues = (g: GeneralDraft, c: GeneralChecks, initial: Settings) => ({
  ...pick(INT_SETTING_KEYS, (k) => (c[k].ok ? c[k].n : initial[k])),
  ...(pick(PLAIN_SETTING_KEYS, (k) => g[k]) as Pick<Settings, PlainSetting>),
  userName: g.userName.trim(),
})
