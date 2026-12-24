/**
 * CLI 交给钩子的原生输入怎么认、面板的回答怎么套成它要的输出。
 * 从 ./index.ts 拆出来：面板外的钩子程序（server/external/hook/main.ts）每改一次文件就起一次，要打成很小的单文件，
 * 所以这里不引 zod、不带界面文案，类型只 import type
 */
import type { ToolKind } from './defs.ts'
import type { HooksSpec } from './index.ts'
import { patchPaths } from './patch.ts'

/** 认一次工具调用要的那几项 */
export type ToolSpec = Pick<HooksSpec, 'toolNames' | 'toolFields' | 'editCommands'>

/** 按模板填 {reason} / {text}：模板里的字符串原样替换，对象、数组逐层替换 */
export function fillTpl(tpl: unknown, vars: { reason?: string; text?: string; event?: string }): unknown {
  if (typeof tpl === 'string')
    return tpl
      .replace(/\{reason\}/g, () => vars.reason ?? '')
      .replace(/\{text\}/g, () => vars.text ?? '')
      .replace(/\{event\}/g, () => vars.event ?? '')
  if (Array.isArray(tpl)) return tpl.map((x) => fillTpl(x, vars))
  if (tpl && typeof tpl === 'object')
    return Object.fromEntries(Object.entries(tpl).map(([k, v]) => [k, fillTpl(v, vars)]))
  return tpl
}

/** 原生输入去掉几个字段（模型回复、用户原话）：转发的和面板这一侧各丢一遍，漏了一边也不会进到判断里 */
export function dropFields<T>(native: T, drop: readonly string[]): T {
  if (!native || typeof native !== 'object') return native
  const o = { ...native } as Record<string, unknown>
  for (const k of drop) delete o[k]
  return o as T
}

/** 这次调用面板外的自动保护不该管（CLI 定义的 hooks.skipWhen，例如 Codex 在改别的机器上的文件） */
export const skipsNative = (spec: Pick<HooksSpec, 'skipWhen'>, native: Record<string, unknown>): boolean =>
  !!spec.skipWhen && native[spec.skipWhen.field] === spec.skipWhen.value

/**
 * 工具名在这个 CLI 里属于哪一类（shell / edit / read），没登记的返回 undefined。
 * 「哪个工具名是跑命令、改文件、读文件」只认 CLI 定义的 hooks.toolNames 这一份：钩子的 matcher、守卫（hookFacts）
 * 和对话记录的解析（server/exec/parsers.ts）都从这里取，不在代码里另写一份名单。
 * 以前解析层写死 `case 'Bash'`，Windows 上 Claude Code 的 PowerShell 工具被记成 other，收尾自检数不到动作、
 * 守卫也管不到（用户 2026-11-05 报）
 */
export function toolKindOf(spec: Pick<HooksSpec, 'toolNames'> | undefined, name: string): ToolKind | undefined {
  if (!spec || !name) return undefined
  return Object.entries(spec.toolNames).find(([, names]) => names.includes(name))?.[0] as ToolKind | undefined
}

export interface NativeTool {
  kind: ToolKind
  name: string
  input: Record<string, unknown>
  /** 要动的文件，照原文（补丁里的常是相对路径） */
  paths: string[]
}

/** 原生输入里是哪个工具、要动哪些文件；不是工具事件时没有 */
export function nativeTool(spec: ToolSpec, native: Record<string, unknown>): NativeTool | undefined {
  const name = native[spec.toolFields.name]
  if (typeof name !== 'string' || !name) return undefined
  const raw = native[spec.toolFields.input]
  const input = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}
  let kind: ToolKind = toolKindOf(spec, name) ?? 'any'
  const cmd = typeof input.command === 'string' ? input.command.trim() : ''
  if (kind === 'shell' && spec.editCommands.some((c) => cmd.startsWith(c))) kind = 'edit'
  const field = spec.toolFields.path.map((k) => input[k]).find((v) => typeof v === 'string') as string | undefined
  return { kind, name, input, paths: field ? [field] : kind === 'edit' ? patchPaths(input) : [] }
}
