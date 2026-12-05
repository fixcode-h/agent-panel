/**
 * 改完代码的轻量风格检查（内置钩子 code-style-check）：只看这次改文件要新增的行，加上文件原有内容做对照，
 * 认出几种代码风格技能里写了、模型却常犯的写法，在工具前补一句提醒。只提醒不拦截，不看模型回复文字（ADR 0041、0049）。
 *
 * 为什么要机器检查：风格技能正文只在第一次改这类文件时推一次，长对话后半段模型照样会忘
 * （2026-12-05 用户给的碰杯系统 Lua：50 个 self 成员一个 ---@field 都没有、注释占四分之一、15 条入口日志）。
 * 规则按语言登记在 STYLE_CHECKS，一种检查一项；新语言、新检查只往表里加
 */
import { LUA_STYLE_CHECKS } from './lua-style.ts'

/** 一条提醒：key 用来去重（同一个对话里同一条只提醒一次），text 是给模型看的一句话 */
export interface StyleFinding {
  key: string
  text: string
}

export interface StyleCheckInput {
  /** 这次要新增的行（新文本减去旧文本里已有的行） */
  added: string[]
  /** 文件改之前的全文（读不到是空串）；声明这类要看整个文件的检查用 */
  before: string
}

export interface StyleCheck {
  id: string
  /** 哪个技能里写着这条规则，提醒里点名 */
  skill: string
  /** 认哪些文件（按路径） */
  file: RegExp
  run: (input: StyleCheckInput) => StyleFinding[]
}

export const STYLE_CHECKS: StyleCheck[] = [...LUA_STYLE_CHECKS]

/** 对一个文件跑所有对得上的检查；key 前面带上检查 id，调用方按它去重 */
export function runStyleChecks(file: string, input: StyleCheckInput): (StyleFinding & { skill: string })[] {
  if (!input.added.length) return []
  return STYLE_CHECKS.filter((c) => c.file.test(file)).flatMap((c) =>
    c.run(input).map((f) => ({ key: `${c.id}:${f.key}`, text: f.text, skill: c.skill })),
  )
}

/** 一次最多带几条，多了只写条数：提醒是让它回头看，不是替它逐条列 */
const MAX_LINES = 6

export function styleCheckText(file: string, findings: { text: string; skill: string }[]): string {
  if (!findings.length) return ''
  const skills = [...new Set(findings.map((f) => f.skill))].join('、')
  const lines = findings.slice(0, MAX_LINES).map((f) => `- ${f.text}`)
  if (findings.length > MAX_LINES) lines.push(`- 另有 ${findings.length - MAX_LINES} 条同类问题`)
  return [`【面板】\`${file}\` 这次的改动不符合 ${skills}，改完这一步接着把它们改掉：`, ...lines].join('\n')
}
