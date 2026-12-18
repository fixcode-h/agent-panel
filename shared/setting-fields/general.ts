/**
 * 「常规」页那些一项一个输入框 / 开关的设置，只在这里登记一次（重构设计 2026-12-18 的 G15）。
 * 以前加一个数字项要改四处：schema 里写范围和默认值、设置页草稿（general-draft.ts）再写一遍范围、
 * 保存时取值（settings-value.ts）、AI 能不能读写的白名单（server/app-actions/settings.ts），漏一处就是「界面能填、保存不进」或「AI 看不到」。
 * 现在：这里加一行，schema 里写 `字段: intSetting('字段')`（旁边写它是干什么的），设置页加一行界面，其余都从这里推。
 */
import { z } from 'zod'

interface IntField {
  min: number
  max: number
  def: number
  /** 旧数据里的值不合法时退回默认值（不写的话整份设置解析失败）；新字段都写 true */
  lenient?: boolean
  /** AI（面板动作 settings.get / settings.set）能读能改；密钥、访问控制、路径、地址这类不给 */
  ai?: boolean
}

// 模块状态：常量，加载后不改
export const INT_SETTINGS = {
  stepTimeoutMinutes: { min: 0, max: 1440, def: 0, ai: true },
  idleTimeoutMinutes: { min: 0, max: 1440, def: 15, ai: true },
  childIdleAskMinutes: { min: 0, max: 1440, def: 3, lenient: true, ai: true },
  presenceGraceMinutes: { min: 0, max: 1440, def: 60, ai: true },
  childDoneKeepMinutes: { min: 0, max: 1440, def: 5, lenient: true, ai: true },
  autoArchiveDays: { min: 0, max: 3650, def: 0, lenient: true, ai: true },
  backgroundLimit: { min: 1, max: 64, def: 64, lenient: true, ai: true },
  inlineFileKB: { min: 0, max: 1024, def: 64, lenient: true, ai: true },
  longPasteChars: { min: 0, max: 1_000_000, def: 5000, lenient: true, ai: true },
} as const satisfies Record<string, IntField>

export type IntSetting = keyof typeof INT_SETTINGS
export const INT_SETTING_KEYS = Object.keys(INT_SETTINGS) as IntSetting[]

/** schema 里这一项的写法：范围和默认值取登记的 */
export function intSetting(key: IntSetting) {
  const f: IntField = INT_SETTINGS[key]
  const base = z.number().int().min(f.min).max(f.max)
  return f.lenient ? base.catch(f.def).default(f.def) : base.default(f.def)
}

/**
 * 「常规」页上原样存取的项（开关、下拉、文本）：草稿里就是设置里的值。ai 的含义同上。
 * requireToken（访问控制）、shell（面板会执行的程序）、bugAuthor / bugBar / resumeAfterRestart 不给 AI
 */
// 模块状态：常量，加载后不改
export const PLAIN_SETTINGS = {
  reclaimIdleCli: { ai: true },
  resumeAfterRestart: {},
  openBrowser: { ai: true },
  requireToken: {},
  askUserDefault: { ai: true },
  bugAuthor: {},
  bugBar: {},
  userName: { ai: true },
  developerMode: { ai: true },
  shell: {},
  contentWidth: { ai: true },
  fileFormat: { ai: true },
  language: { ai: true },
} as const satisfies Record<string, { ai?: boolean }>

export type PlainSetting = keyof typeof PLAIN_SETTINGS
export const PLAIN_SETTING_KEYS = Object.keys(PLAIN_SETTINGS) as PlainSetting[]

/** 登记成 AI 可读写的那些键 */
export const AI_GENERAL_SETTINGS: (IntSetting | PlainSetting)[] = [
  ...INT_SETTING_KEYS.filter((k) => (INT_SETTINGS[k] as IntField).ai),
  ...PLAIN_SETTING_KEYS.filter((k) => (PLAIN_SETTINGS[k] as { ai?: boolean }).ai),
]

/** 输入框原文是不是这一项范围里的整数 */
export function intCheck(key: IntSetting, text: string): { n: number; ok: boolean } {
  const { min, max } = INT_SETTINGS[key]
  const n = Number(text)
  return { n, ok: text.trim() !== '' && Number.isInteger(n) && n >= min && n <= max }
}
