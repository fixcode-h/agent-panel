/**
 * 把 for 循环摊平成普通的几段（用户 2026-12-21：`cd 目录 && for p in A.luac B.luac; do p4 fstat "$p"; stat "$p"; done` 每次都弹卡）。
 * 只认 `for 变量 in 字面量…; do …; done`：列表里没有变量、命令替换和 `~`；循环体里用到循环变量的地方换成一个普通的词，
 * 之后照普通命令判断（只读、放行规则）。循环体里每一段都得自己过关，循环本身不放宽任何东西。
 * 认不准（嵌套、while、列表里带变量）就原样返回，调用方照常按「带变量」处理
 */
import { splitTop } from './parse.ts'

/** 循环变量换成的词：普通文件名的样子，不会被当成选项或路径之外的东西 */
const ITEM = 'LOOP_ITEM'

export function flattenLoops(command: string): string {
  const parts = splitTop(command)
  if (!parts?.some((p) => /^for\s/.test(p.text))) return command
  // 放后台的（&）不摊平：摊平后只用 `;` 连，会把 & 丢掉
  if (parts.some((p) => p.op === '&') || /(^|[^&])&\s*$/.test(command.trim())) return command
  const vars: string[] = []
  let depth = 0
  const out: string[] = []
  for (const p of parts) {
    let text = p.text
    const head = /^for\s+([A-Za-z_]\w*)\s+in\s+(.+)$/.exec(text)
    if (head) {
      // 嵌套循环、列表里带变量或命令替换、`~`：认不准
      if (depth > 0 || /[`$~()<>]/.test(head[2])) return command
      vars.push(head[1])
      depth = 1
      continue
    }
    if (depth === 1 && /^do(\s|$)/.test(text)) {
      depth = 2
      text = text.slice(2).trim()
      if (!text) continue
    }
    if (text === 'done') {
      if (depth !== 2) return command
      depth = 0
      continue
    }
    // for 之后没跟 do、或者循环里还有 do/done 以外的控制词：认不准
    if (depth === 1 || /^(for|while|until|if|then|else|elif|fi|case|esac|do|done)(\s|$)/.test(text)) return command
    for (const v of vars) text = text.replace(new RegExp(`\\$\\{${v}\\}|\\$${v}(?![A-Za-z0-9_])`, 'g'), ITEM)
    out.push(text)
  }
  // 各段只用 `;` 连：调用方只按段判断（只读、放行规则），不看段之间是 && 还是 ;
  return depth === 0 && out.length ? out.join('; ') : command
}
