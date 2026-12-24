/**
 * 校验交给 Agent 的说明（ADR 0086）：改完自动跑的结果。是提示词，不翻译；
 * 长度按 ADR 0067（默认不超过 4000 字）。没报错时自动校验什么都不说（用户 2026-11-26 定：没报错不打扰）
 */
import { clipText, type ToolRunResult } from '../../custom-tools/text.ts'
import type { VerifyRun } from './types.ts'

/** 一次校验跑完：记录里的那份 + 给 Agent 看的报错和尾部 */
export interface VerifyOutput {
  run: VerifyRun
  /** 在这次改的文件里的，没写是哪个文件的也在这里 */
  errors: ToolRunResult['errors']
  /** 查整个项目的工具才有：在这次没改的文件里的 */
  elsewhere?: ToolRunResult['errors']
  /** 没改的文件里、前面已经说过的几处，不在 elsewhere 里 */
  told?: number
  tail: string[]
}

const ERR_MAX = 20

const errLines = (errors: VerifyOutput['errors']) =>
  errors
    .slice(0, ERR_MAX)
    .map((e) => `  ${e.file ? `${e.file}${e.line ? `:${e.line}` : ''}: ` : ''}${e.msg}`)
    .join('\n') + (errors.length > ERR_MAX ? `\n  ……还有 ${errors.length - ERR_MAX} 处` : '')

/** 没改的文件里的报错：说清楚可能不是它的事，不能让它去「修」别人改到一半的文件 */
function elsewhereNote({ errors, elsewhere = [], told = 0 }: VerifyOutput, files: string): string {
  const lead = errors.length ? '' : `查的是整个项目：你刚改的 ${files}没有报错；`
  const same = told ? `没改的文件里有 ${told} 处报错前面说过了` : ''
  if (!elsewhere.length) return lead && `${lead}${same}。`
  return `${lead}没改的文件里有 ${elsewhere.length} 处报错${told ? `（另有 ${told} 处前面说过了）` : ''}：\n${errLines(elsewhere)}\n是你这次的改动引起的（改了接口、删了函数）才去改；不是的不要动，可能是别人或别的会话正在改，告诉用户就行。`
}

const who = (r: VerifyRun) => `自建工具「${r.name}」（${r.tool}）`
const log = (r: VerifyRun) => (r.logFile ? `\n完整日志：${r.logFile}` : '')

/** 一个工具这次的结果写成一段；通过的返回空串 */
function oneNote(o: VerifyOutput): string {
  const r = o.run
  const files = `${r.files.length} 个文件`
  if (r.outcome === 'ok') return ''
  if (r.outcome === 'errors') {
    const own =
      o.errors.length && `查了你刚改的 ${files}，有 ${o.errors.length} 处报错，先改好再继续：\n${errLines(o.errors)}`
    const rest = (o.elsewhere?.length || o.told) && elsewhereNote(o, files)
    return `${who(r)}${[own, rest].filter(Boolean).join('\n')}${log(r)}`
  }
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
