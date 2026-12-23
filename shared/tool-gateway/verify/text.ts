/**
 * 校验交给 Agent 的说明（ADR 0086）：改完自动跑的结果。是提示词，不翻译；
 * 长度按 ADR 0067（默认不超过 4000 字）。没报错时自动校验什么都不说（用户 2026-11-26 定：没报错不打扰）
 */
import { clipText, type ToolRunResult } from '../../custom-tools/text.ts'
import type { VerifyRun } from './types.ts'

/** 一次校验跑完：记录里的那份 + 给 Agent 看的报错和尾部 */
export interface VerifyOutput {
  run: VerifyRun
  errors: ToolRunResult['errors']
  tail: string[]
}

const ERR_MAX = 20

const errLines = (o: VerifyOutput) =>
  o.errors
    .slice(0, ERR_MAX)
    .map((e) => `  ${e.file ? `${e.file}${e.line ? `:${e.line}` : ''}: ` : ''}${e.msg}`)
    .join('\n') + (o.errors.length > ERR_MAX ? `\n  ……还有 ${o.errors.length - ERR_MAX} 处` : '')

const who = (r: VerifyRun) => `自建工具「${r.name}」（${r.tool}）`
const log = (r: VerifyRun) => (r.logFile ? `\n完整日志：${r.logFile}` : '')

/** 一个工具这次的结果写成一段；通过的返回空串 */
function oneNote(o: VerifyOutput): string {
  const r = o.run
  const files = `${r.files.length} 个文件`
  if (r.outcome === 'ok') return ''
  if (r.outcome === 'errors')
    return `${who(r)}查了你刚改的 ${files}，有 ${r.errors} 处报错，先改好再继续：\n${errLines(o)}${log(r)}`
  if (r.outcome === 'failed')
    return `${who(r)}查了你刚改的 ${files}，没通过（没认出具体报错行），输出最后几行：\n${o.tail.slice(-12).join('\n')}${log(r)}`
  if (r.outcome === 'timeout')
    return `${who(r)}查你刚改的 ${files}时超过限时，面板已停下：这批改动还没校验完。${r.note ?? ''}不一定是代码的问题；需要的话用 custom_tool action=run id=${r.tool} 自己跑一次，或告诉用户这个检查太慢。`
  return `${who(r)}没跑起来：${r.note ?? '原因不明'}。这是检查工具本身的问题，不是你的代码：告诉用户在「技能与 MCP → 工具」里修它；你刚改的 ${files}先按项目说明里的检查方式自己确认。`
}

/** 改完自动校验推回去的补充说明：全部通过时为空串（不打扰） */
export function verifyNote(outs: VerifyOutput[]): string {
  const parts = outs.map(oneNote).filter(Boolean)
  if (!parts.length) return ''
  const more = outs.map((o) =>
    o.run.note && o.run.outcome !== 'timeout' && o.run.outcome !== 'spawn' ? o.run.note : '',
  )
  return clipText(
    `【面板】改完自动校验：${parts.join('\n\n')}${more
      .filter(Boolean)
      .map((m) => `\n（${m}）`)
      .join('')}`,
    4000,
  )
}
