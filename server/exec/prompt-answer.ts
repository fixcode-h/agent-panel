import { stripAnsi } from '../../shared/ansi.ts'

/**
 * 按提示作答：交互式命令（aliyun configure 这类）一个问题一个问题地从 stdin 读，
 * 而且每问一次新建一个读取缓冲——一次把所有答案写进去，后面的问题就读不到了。
 * 所以要看着 stdout：出现某个提示（多半不带换行，结尾是「: 」）时才写对应的一行。
 */
export interface PromptRule {
  /** 提示的样子：只和「上次作答以来的输出」比，对上了就答一次 */
  match: RegExp
  /** 要写的一行（不含换行）；{1}、{2}… 换成 values 里的第几项 */
  reply: string
}

/**
 * 返回喂 stdout 的函数：每来一块输出就看一眼，对上规则就 write 一行。
 * 同一段输出只答一次（答完从头攒），所以「默认区域 [] :」这种一问一答不会重复写
 */
export function promptAnswerer(rules: PromptRule[], write: (line: string) => void, values: string[] = []) {
  let pending = ''
  return (chunk: string) => {
    pending = (pending + stripAnsi(chunk)).slice(-2000)
    const rule = rules.find((r) => r.match.test(pending))
    if (!rule) return
    pending = ''
    write(`${rule.reply.replace(/\{(\d+)\}/g, (_, i: string) => values[Number(i) - 1] ?? '')}\n`)
  }
}
