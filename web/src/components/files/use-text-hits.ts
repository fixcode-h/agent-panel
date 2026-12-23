import { useMemo } from 'react'
import { findHits, hitsByLine, lineOf, lineStarts } from '@/lib/file-search'

/**
 * 文件弹窗在文字里的搜索结果：全部命中、当前是第几个；阅读代码时另给每行的命中和要滚到的那一行
 * （编辑框自己画高亮和滚动，不需要后两样）
 */
export function useTextHits(
  text: string,
  search: { query: string; caseSensitive: boolean; index: number; seq: number },
  /** 正在文字里搜 */
  on: boolean,
  /** 正在阅读代码（按行画） */
  codeShown: boolean,
) {
  const hits = useMemo(
    () => (on ? findHits(text, search.query, search.caseSensitive) : []),
    [on, text, search.query, search.caseSensitive],
  )
  const byLine = on && codeShown
  const starts = useMemo(() => (byLine ? lineStarts(text) : []), [byLine, text])
  const hitIndex = Math.min(search.index, Math.max(0, hits.length - 1))
  const marks = useMemo(
    () => (byLine ? hitsByLine(hits, starts, hitIndex) : undefined),
    [byLine, hits, starts, hitIndex],
  )
  const marked = !!marks
  const currentHit = useMemo(
    () => (marks && hits[hitIndex] ? { line: lineOf(starts, hits[hitIndex].from), seq: search.seq } : null),
    // 只在换了当前那一处、按了上一个 / 下一个时滚动，打字改了命中不跳
    // oxlint-disable-next-line react-hooks/exhaustive-deps
    [hitIndex, search.seq, marked],
  )
  return { hits, hitIndex, marks, currentHit }
}
