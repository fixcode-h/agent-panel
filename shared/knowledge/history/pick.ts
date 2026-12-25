/** 这次看哪些对话、大约花多少：点「开始找」之前就写在页面上，用户看过再花钱 */
import { findPrompt, PART_ITEMS } from './find.ts'
import { partSizes, STEPS_MAX, WORD_MAX } from './material.ts'
import { SORT_BATCH, SORT_OLD, sortPrompt } from './sort.ts'
import type { HistoryConv, HistoryScan } from './types.ts'

/** 一个顶层对话里用户说过的话有多少（含名下子对话里说的）；内容这时候不读，几百个对话读一遍要好几秒 */
export interface HistoryTalk {
  id: string
  title: string
  said: { at: string; len: number }[]
  /** 分叉时从更早的对话抄来的那几句（键见 ./said.ts 的 sameWords）：在那边看，不看两遍、不算说过两次 */
  copied?: ReadonlySet<string>
  /** 它或名下的子对话还在跑：等停下来再看，免得只看到一半 */
  busy: boolean
}

/** 用户一共没说几个字的对话（「继续」）没什么可找的，不花这个钱 */
const MIN_CHARS = 8

const lastAt = (t: HistoryTalk) => t.said.reduce((m, w) => (w.at > m ? w.at : m), '')
/** 上次看过以后新说的 */
const freshOf = (t: HistoryTalk, seen: Map<string, HistoryConv>) => {
  const at = seen.get(t.id)?.at ?? ''
  return t.said.filter((w) => w.at > at)
}

/** 还没看过的（或看过以后又说了话的），最近说过话的在前。上次没看成的单独算，由用户点「再看一次」：剩下的话再少也看，不然那条提示一直消不掉 */
export function pickTalks(talks: HistoryTalk[], convs: HistoryConv[], mode: HistoryScan['mode']): HistoryTalk[] {
  if (mode === 'sort') return []
  const seen = new Map(convs.map((c) => [c.id, c]))
  return talks
    .filter((t) => !t.busy && !!seen.get(t.id)?.error === (mode === 'retry'))
    .filter((t) => mode === 'retry' || freshOf(t, seen).reduce((n, w) => n + w.len, 0) >= MIN_CHARS)
    .sort((a, b) => (lastAt(a) < lastAt(b) ? 1 : -1))
}

/** 用户的每句话旁边平均带多少字的「Agent 做了什么」；一条找到的、一条整理的在提示词里大约多少字 */
const PER_WORD = 260
const PER_FOUND = 220
const PER_ITEM = 180
/** 整理时每条新的带几段写着的原文，每段多少字 */
const PER_WRITTEN = 3 * 220
/** 汉字和代码混着算，一个 token 大约多少字 */
const CHARS = 1.5
/** 关不掉思考的模型，每问一次多花多少 token */
const THINK = 1_200

export interface TokenUse {
  input: number
  output: number
}

/** 大约多少 token，宁可估高一点：按真正分段、分批的办法算，合并那一步也算上 */
export function scanTokens(o: {
  talks: HistoryTalk[]
  convs: HistoryConv[]
  /** 已经找到、还没合并过的有几条；合并过的有几条 */
  waiting: number
  old: number
  thinks: boolean
}): TokenUse {
  const seen = new Map(o.convs.map((c) => [c.id, c]))
  const intro = findPrompt({ title: '', text: '', part: 1, parts: 1 }).length
  let input = 0
  let calls = 0
  let found = 0
  for (const t of o.talks) {
    const lens = freshOf(t, seen).map((w) => Math.min(w.len, WORD_MAX))
    let from = 0
    for (const n of partSizes(lens)) {
      const said = lens.slice(from, (from += n)).reduce((a, b) => a + b, 0)
      input += intro + said + Math.min(n * PER_WORD, STEPS_MAX)
      // 平均三句话里有一句是在纠正
      found += Math.min(PART_ITEMS, Math.ceil(n / 3))
      calls++
    }
  }
  let output = found * PER_FOUND
  const fresh = o.waiting + found
  const batches = Math.ceil(fresh / SORT_BATCH)
  if (batches) {
    const old = Math.min(o.old + found, SORT_OLD)
    input +=
      batches * (sortPrompt({ fresh: [], old: [], written: new Map() }).length + old * PER_ITEM) +
      fresh * (PER_ITEM + PER_WRITTEN)
    output += fresh * 60
    calls += batches
  }
  return { input: Math.round(input / CHARS), output: Math.round(output / CHARS) + (o.thinks ? calls * THINK : 0) }
}
