/**
 * 子对话请父对话收尾（submit_merge）时还差什么，一次列全（报告 B4，2026-12-23）。
 * 以前十几道检查过一道报一道：缺评审步骤、没写处置、没写交接摘要各退一次，每次都是一次白跑的调用。
 * 现在能一起查的都查完，按「先做哪个」排好序一次说清；这里只管怎么写给 Agent 看，查什么在 server/tasks/merge/checks.ts。
 * 纯函数；交给 Agent 的话是提示词，不翻译
 */

/** 还差的一件事 */
export interface WrapOwed {
  /** 差什么、下一步调什么，一两句 */
  text: string
  /** 怎么做的长说明（评审怎么派、交接摘要的模板）：和上次退回时一样就不再贴一遍 */
  how?: string
  /** 这一件做完面板才查得了的下一件：现在先说一声，免得它以为就差这一件 */
  then?: string
}

const LEAD = '没有请求收尾：'
/** 各道门禁自己写的开头去掉：几件事排在一起时只在最前面说一次 */
const bare = (s: string) => s.replace(new RegExp(`^${LEAD}`), '').trim()

const line = (x: WrapOwed) => bare(x.text) + (x.then ? `（这一件做完，面板才能接着查：${x.then}）` : '')

/**
 * 退回时写给 Agent 的话。told 是上次退回时已经贴过的长说明：这次还是那几段就只提一句，不重复贴；
 * 再下一次会重新贴一遍（只记上一次贴过的），中间压缩过上下文的也找得回来。
 * 返回的 told 留给下一次用
 */
export function owedText(
  items: WrapOwed[],
  told: ReadonlySet<string> = new Set(),
): { info: string; told: Set<string> } {
  const hows = [...new Set(items.map((x) => x.how?.trim() ?? '').filter(Boolean))]
  const fresh = hows.filter((h) => !told.has(h))
  const guide = [
    ...fresh,
    ...(fresh.length < hows.length ? ['（没写怎么做的那几件，做法和上次退回时写的一样。）'] : []),
  ].join('\n\n')
  const head =
    items.length === 1
      ? `${LEAD}${line(items[0])}`
      : `${LEAD}还差 ${items.length} 件，已经一次查全，按这个顺序做，都做完再调用一次 submit_merge：\n${items.map((x, i) => `${i + 1}. ${line(x)}`).join('\n')}`
  return { info: guide ? `${head}\n\n${guide}` : head, told: new Set(fresh) }
}
