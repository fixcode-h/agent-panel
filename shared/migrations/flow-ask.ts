/**
 * 迁移 0014 的转换（server/migrations/0014-flow-ask.ts）：工作流提问关着时记下的「待你决定」，
 * 以前存成挂 panel 警告的系统消息（界面上是「面板出错」，没法回答），换成带 flowAsk 的消息（shared/flow/ask.ts）。
 * 旧消息只在警告的原始信息里存了问题（多个问题用「；」连着），没有选项：拆回一个个问题，用户自己输入回答
 */
type Raw = Record<string, unknown>
const isObj = (v: unknown): v is Raw => !!v && typeof v === 'object' && !Array.isArray(v)

/** 旧「待你决定」那行的开头：中文界面和英文界面各一种（文案在 shared/flow/ask.ts 的 flowAskText） */
const LEADS = ['待你决定：', 'For you to decide:']

/** 一条消息要改就就地改，返回改没改 */
export function liftFlowAsk(m: Raw): boolean {
  if (m.role !== 'system' || m.flowAsk || typeof m.step !== 'string' || !m.step) return false
  const a = m.alert
  if (!isObj(a) || a.kind !== 'panel' || typeof a.detail !== 'string') return false
  const text = typeof m.text === 'string' ? m.text : ''
  if (!LEADS.some((x) => text.startsWith(x))) return false
  const questions = a.detail
    .split('；')
    .map((q) => q.trim())
    .filter(Boolean)
    .map((question) => ({ header: '', question, options: [], multiSelect: false }))
  if (!questions.length) return false
  m.flowAsk = { questions }
  delete m.alert
  return true
}
