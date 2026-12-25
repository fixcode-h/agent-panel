/**
 * PowerShell 里 `rg … | Select-Object -First 40`：取够 40 行就把前面的程序停掉，退出码成了 255（-1），
 * Claude Code 按退出码报失败，可要的几十行已经拿全了。照单全收的话界面标红、计进「n 次失败」，经验也当成踩坑记
 * （用户 2026-12-25 的真实对话）。bash 的 `| head` 退出码取 head 的，不会这样
 */
import { statements } from './lex.ts'

/** 只认「取前 n 行就停」的写法：-Last、-Skip 会读完整个输出，不会把前面的程序停掉 */
const TAKES_FIRST = /^(?:select-object|select)\b.*\s-f(?:i|ir|irs|irst)?\b/is

/** 这次「失败」只是取够行数、把前面的程序提前停了：最后一条管道以取前几行收着，退出码 255，而且真的有输出 */
export function stoppedEarly(command: string, output: string): boolean {
  const m = /^\s*(?:Error:\s*)?Exit code (?:255|-1)\s*\n([\s\S]*\S)/.exec(output)
  if (!m) return false
  let cut = false
  // 走到新的一条命令就重新算：退出码是最后那条的
  for (const s of statements(command)) cut = s.op === '|' && (cut || TAKES_FIRST.test(s.text.trim()))
  return cut
}
