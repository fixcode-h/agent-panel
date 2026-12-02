/**
 * 一段话的「形式」：多长、有没有标题 / 表格 / 代码块、列了几项。
 * 展示规则（registry.ts）按它决定这段话算不算报告、能不能收进折叠行。
 * 只数字数和 Markdown 结构，不看说了什么：这是决定怎么摆，不是判断做没做完（ADR 0041 / 0049 / 0090）
 */

export interface TextForm {
  /** 去掉首尾空白后的字数 */
  chars: number
  headings: number
  tables: number
  codeBlocks: number
  /** 列表项（- / * / + / 1. / 1)）的行数，代码块里的不算 */
  listItems: number
}

const HEADING = /^#{1,6}\s+\S/
const TABLE_SEP = /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)+\|?\s*$/
const LIST = /^\s*(?:[-*+]|\d+[.)])\s+\S/
const FENCE = /^\s*(```|~~~)/

export function textForm(text: string): TextForm {
  const body = text.trim()
  const form: TextForm = { chars: [...body].length, headings: 0, tables: 0, codeBlocks: 0, listItems: 0 }
  let inCode = false
  for (const line of body.split('\n')) {
    if (FENCE.test(line)) {
      // 一对围栏算一个代码块：开的时候记
      if (!inCode) form.codeBlocks++
      inCode = !inCode
      continue
    }
    if (inCode) continue
    if (HEADING.test(line)) form.headings++
    else if (TABLE_SEP.test(line)) form.tables++
    else if (LIST.test(line)) form.listItems++
  }
  return form
}

/** 什么样的话算报告：设置 → 组件 →「折叠规则」里调（只能往「更多算报告」的方向调，见 registry.ts 的 REPORT_LIMITS） */
export interface ReportPrefs {
  /** 字数到这么多就算 */
  chars: number
  /** 列表到这么多项就算 */
  listItems: number
  /** 带代码块算不算（标题、表格一直算） */
  code: boolean
}

export function isReport(form: TextForm, p: ReportPrefs) {
  return (
    form.chars >= p.chars ||
    form.headings > 0 ||
    form.tables > 0 ||
    form.listItems >= p.listItems ||
    (p.code && form.codeBlocks > 0)
  )
}
