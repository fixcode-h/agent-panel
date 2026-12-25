/**
 * 说明文件、技能、已有教训里是不是已经写了这一条：先按用词挑出最像的几段，再交给模型判。
 * 全部塞给模型的话，光技能就有几十万字
 */
import { queryTerms } from '../../experience.ts'

/** 别处写着的一段：label 是出处（「AGENTS.md」「lua-code-style 技能」「已有的教训」） */
export interface Written {
  label: string
  text: string
}

/** 一段最多多少字：再长的不止说一件事，按句子切开，不能只留开头——后半段写着的就当没写过了 */
const TEXT_MAX = 360
const TEXT_MIN = 8

function chunks(text: string): string[] {
  const out: string[] = []
  for (const s of text.split(/(?<=[。；;！？])/).flatMap((x) => x.match(new RegExp(`[^]{1,${TEXT_MAX}}`, 'g')) ?? []))
    if (out.length && out.at(-1)!.length + s.length <= TEXT_MAX) out[out.length - 1] += s
    else out.push(s)
  return out
}

/** 一份 Markdown 拆成一条一条：列表项、段落、表格行各算一段，代码块跳过；上面的小标题接在前面，单看一条才看得懂 */
export function writtenOf(label: string, md: string): Written[] {
  const out: Written[] = []
  let head = ''
  let cur = ''
  let fenced = false
  const flush = () => {
    // 加粗和反引号去掉：和词粘在一起时按词就查不到了（`**禁止 rebase**` 切出来是 `rebase**`）
    const text = cur
      .replace(/\*\*|`/g, '')
      .replace(/\s+/g, ' ')
      .trim()
    if (text.length >= TEXT_MIN)
      for (const x of chunks(text)) out.push({ label, text: head ? `${head}：${x.trim()}` : x.trim() })
    cur = ''
  }
  for (const raw of md.replace(/\r\n?/g, '\n').split('\n')) {
    if (/^\s*(```|~~~)/.test(raw)) {
      flush()
      fenced = !fenced
      continue
    }
    if (fenced) continue
    const title = /^#{1,6}\s+(.*)$/.exec(raw)
    if (title) {
      flush()
      head = title[1].trim().slice(0, 40)
    } else if (!raw.trim() || /^\s*<!--/.test(raw)) flush()
    else if (/^\s*(?:[-*+]|\d+[.)、]|\|)\s*/.test(raw)) {
      flush()
      cur = raw.replace(/^\s*(?:[-*+]|\d+[.)、]|\|)\s*/, '')
    } else cur += ` ${raw.trim()}`
  }
  flush()
  return out
}

/**
 * 找最像的几段。词越少见越能说明问题（「声明」「换行」比「文件」「不要」有用），按出现在几段里打折；
 * 一共只有一两个常见词对上的不算像，不拿去问模型
 */
export function writtenIndex(list: Written[]) {
  const terms = list.map((w) => new Set(queryTerms(w.text)))
  const inDocs = new Map<string, number>()
  for (const s of terms) for (const w of s) inDocs.set(w, (inDocs.get(w) ?? 0) + 1)
  const weight = (w: string) => Math.log(1 + list.length / (inDocs.get(w) ?? 1))
  return (text: string, max = 3): Written[] => {
    const q = queryTerms(text)
    if (!q.length || !list.length) return []
    const total = q.reduce((n, w) => n + weight(w), 0)
    const hits: { w: Written; score: number }[] = []
    terms.forEach((s, i) => {
      let score = 0
      let n = 0
      for (const w of q)
        if (s.has(w)) {
          score += weight(w)
          n++
        }
      if (n >= 3 && score / total >= 0.12) hits.push({ w: list[i], score })
    })
    return hits
      .sort((a, b) => b.score - a.score)
      .slice(0, max)
      .map((x) => x.w)
  }
}
