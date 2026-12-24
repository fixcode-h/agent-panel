/**
 * 从用户的文件里拿掉面板当初接在末尾的一段（标记块、TOML 表），剩下的和写之前逐字相同。
 * 面板接上去时在前面补过 pad 个换行（空一行、或原文没有结尾换行时多补一个），这里照数删回去；
 * 文件后来被编辑器换成 CRLF 也认。用户自己动过空行（前面只剩一个换行）时不删，不去吃用户内容的结尾换行。
 */

/** 去掉 before 末尾补过的 pad 个换行 */
export function cutPad(before: string, pad: number): string {
  if (!pad || !/\n\r?\n$/.test(before)) return before
  let out = before
  for (let i = 0; i < pad; i++) out = out.replace(/\r?\n$/, '')
  return out
}

/**
 * 去掉 [from, to) 这一段再接上。原文没有结尾换行、用户又紧跟着在后面加了内容时补一个换行，
 * 不然两行会粘在一起（TOML 会整个读不通）
 */
export function cutRange(text: string, from: number, to: number, pad: number): string {
  const before = cutPad(text.slice(0, from), pad)
  const after = text.slice(to)
  const glue = before && after && !before.endsWith('\n') && !/^\r?\n/.test(after)
  return `${before}${glue ? (text.includes('\r\n') ? '\r\n' : '\n') : ''}${after}`
}

/** 文件用哪种换行：按第一个换行认，一个都没有按 \n */
export const newlineOf = (text: string) => (/\r?\n/.exec(text)?.[0] === '\r\n' ? '\r\n' : '\n')
