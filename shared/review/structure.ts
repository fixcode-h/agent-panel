/**
 * 评审提示词里的「这次改动的结构」：面板从差异里数出新建了哪些文件、往哪些已有文件加了新函数、新出现了哪些布尔状态成员，
 * 交给评审对照「代码放哪」那一条（评审角色的清单）。只给事实、不下结论，也不拦截。
 *
 * 为什么：评审只看差异、不评整体架构，每一步合规的小改动累积起来就是一个塞满不相干职责和补丁标记的大文件
 * （designs/Agent编码质量-问题分析与方案.md 第 2.2 节）。评审看得到「这次往哪个文件加了几个新函数、几个新标记」，
 * 才能判断这次是不是又把新职责混进了不相干的文件。文件长不算问题（用户 2026-12-05），所以这里不给行数阈值。
 * 交给 Agent 的话是提示词，不翻译
 */
import { fnDefsIn, flagsIn, structureLangFor } from '../code/structure.ts'

interface FileDelta {
  path: string
  created: boolean
  added: string[]
  removed: string[]
  context: string[]
}

/** 按文件拆 unified diff */
export function diffFiles(diff: string): FileDelta[] {
  const out: FileDelta[] = []
  let cur: FileDelta | undefined
  let fromNull = false
  for (const line of diff.split('\n')) {
    if (line.startsWith('diff --git ')) {
      cur = undefined
      fromNull = false
      continue
    }
    if (line.startsWith('--- ')) {
      fromNull = line.slice(4).trim() === '/dev/null'
      continue
    }
    if (line.startsWith('+++ ')) {
      const p = line.slice(4).trim()
      cur =
        p === '/dev/null'
          ? undefined
          : { path: p.replace(/^b\//, ''), created: fromNull, added: [], removed: [], context: [] }
      if (cur) out.push(cur)
      continue
    }
    if (!cur || line.startsWith('@@')) continue
    if (line.startsWith('+')) cur.added.push(line.slice(1))
    else if (line.startsWith('-')) cur.removed.push(line.slice(1))
    else if (line.startsWith(' ')) cur.context.push(line.slice(1))
  }
  return out
}

export interface StructureFacts {
  created: string[]
  /** 往已有文件新加的函数（差异的删除行和上下文里没有的名字） */
  grown: { path: string; fns: string[] }[]
  /** 新出现的布尔状态成员（同上） */
  flags: { path: string; names: string[] }[]
}

/** 一个已有文件新加几个函数起才列出来：一两个多半是同一职责里的辅助函数，列出来只是噪音 */
const GROWN_MIN_FNS = 3
const MAX_ROWS = 10

export function structureFacts(diff: string): StructureFacts {
  const facts: StructureFacts = { created: [], grown: [], flags: [] }
  for (const f of diffFiles(diff)) {
    if (!structureLangFor(f.path)) continue
    if (f.created) {
      facts.created.push(f.path)
      continue
    }
    const seen = new Set([
      ...fnDefsIn(f.path, [...f.removed, ...f.context]),
      ...flagsIn(f.path, [...f.removed, ...f.context]),
    ])
    const fns = fnDefsIn(f.path, f.added).filter((n) => !seen.has(n))
    const flags = flagsIn(f.path, f.added).filter((n) => !seen.has(n))
    if (fns.length >= GROWN_MIN_FNS) facts.grown.push({ path: f.path, fns })
    if (flags.length) facts.flags.push({ path: f.path, names: flags })
  }
  return facts
}

const names = (xs: string[], n = 8) =>
  xs
    .slice(0, n)
    .map((x) => `\`${x}\``)
    .join('、') + (xs.length > n ? ` 等 ${xs.length} 个` : '')

/** 评审提示词里的一节：没有值得看的就返回空 */
export function structurePart(diff: string): string {
  if (!diff) return ''
  const f = structureFacts(diff)
  if (!f.grown.length && !f.flags.length) return ''
  const rows = [
    f.created.length ? `- 新建文件：${f.created.slice(0, MAX_ROWS).join('、')}` : '',
    ...f.grown.slice(0, MAX_ROWS).map((g) => `- 往已有的 ${g.path} 新加函数 ${g.fns.length} 个：${names(g.fns)}`),
    ...f.flags.slice(0, MAX_ROWS).map((g) => `- ${g.path} 新出现的布尔状态成员：${names(g.names)}`),
  ].filter(Boolean)
  return [
    '## 这次改动的结构',
    '面板从差异里数出来的（按文本认，可能把已有成员的新赋值也算进来，以差异为准）：',
    rows.join('\n'),
    '按评审清单里「代码放哪」那一条对照：新加的这批函数是不是这个文件原有职责的一部分；新出现的布尔是不是同一条流程的不同阶段。只评这次造成的，文件原有的结构和文件长短不评。',
  ].join('\n')
}
