/**
 * 交报告、记档案时由面板直接改正的编号和标记（报告 B4，2026-12-23）：这几样 Agent 每次都是照退回的话机械地改一遍，
 * 内容没有任何变化，却要多走一两次调用。样本里 59 份报告退回 27 次，两份栈各标了两个出错点、一份把「S2 → S9」写进编号、
 * 一份重写 quotes 时漏了证据链还在引用的几条，都是这种。改了什么写进回执（notes），它觉得不对还能再改。
 * 只动编号和标记，不替它补内容：现象、根因、归因、时间线没写的照旧退回（report-check.ts）。纯函数，改的是草稿 c
 */
import type { BugCase, Diagnosis } from './diagnosis-schema.ts'

/** 没写编号的补上：前缀 + 没用过的最小号 */
function fillIds(items: { id: string }[], prefix: string): string[] {
  const used = new Set(items.map((x) => x.id.trim()).filter(Boolean))
  const out: string[] = []
  let n = 1
  for (const x of items) {
    if (x.id.trim()) continue
    while (used.has(`${prefix}${n}`)) n++
    x.id = `${prefix}${n}`
    used.add(x.id)
    out.push(x.id)
  }
  return out
}

/** 出错点只能有一个：留写了走哪边的那一跳，都写了或都没写就留最先执行到的，其余改成路过 */
function oneFault(c: BugCase): string {
  const faults = c.stack.filter((h) => h.role === 'fault')
  if (faults.length < 2) return ''
  const keep = faults.find((h) => h.cond?.text.trim()) ?? faults[0]
  const rest = faults.filter((h) => h !== keep)
  for (const h of rest) h.role = 'path'
  return `出错点只能有一个：留了 ${keep.id || keep.fn}，${rest.map((h) => h.id || h.fn).join('、')} 改成了 path。留错了就用 update_bug_case 改 stack 的 role。`
}

/** 「S2 → S9」「S2-S4」「S2、S3」：拆成一个个编号；首尾在同一条路上的把中间几跳也算上 */
function hopIds(raw: string, c: BugCase): string[] {
  const known = new Map(c.stack.filter((h) => h.id.trim()).map((h) => [h.id.trim().toUpperCase(), h]))
  const exact = known.get(raw.trim().toUpperCase())
  if (exact) return [exact.id]
  const hits = raw
    .split(/[^A-Za-z0-9_]+/)
    .map((x) => known.get(x.toUpperCase()))
    .filter((h) => !!h)
  if (hits.length !== 2 || !/→|->|-|~|～|到|至/.test(raw)) return hits.map((h) => h.id)
  // 从后一跳沿 parent 往上走，走到前一跳就是一段路
  const path = [hits[1].id]
  for (let h = hits[1], i = 0; h && h !== hits[0] && i < known.size; i++) {
    const up = known.get(h.parent.trim().toUpperCase())
    if (!up) return hits.map((x) => x.id)
    path.unshift(up.id)
    h = up
  }
  return path[0] === hits[0].id ? path : hits.map((x) => x.id)
}

/** 方案、假设、日志点指向调用栈哪一跳：写成范围的拆开。一处都认不出的不动，照旧退回 */
function fixHops(c: BugCase): string {
  if (!c.stack.some((h) => h.id.trim())) return ''
  const ids = new Set(c.stack.map((h) => h.id))
  const changed: string[] = []
  const one = (raw: string) => {
    if (!raw.trim() || ids.has(raw)) return raw
    const got = hopIds(raw, c)
    if (!got.length) return raw
    if (got[0] !== raw) changed.push(`${raw} → ${got[0]}`)
    return got[0]
  }
  for (const o of c.options)
    o.hops = [
      ...new Set(
        o.hops.flatMap((raw) => {
          if (!raw.trim() || ids.has(raw)) return [raw]
          const got = hopIds(raw, c)
          if (!got.length) return [raw]
          changed.push(`「${raw}」拆成 ${got.join('、')}`)
          return got
        }),
      ),
    ]
  for (const h of c.hypotheses) h.hop = one(h.hop)
  for (const l of c.logPlan) l.hop = one(l.hop)
  return changed.length ? `指向调用栈的编号一项只写一个，已改好：${changed.join('；')}。` : ''
}

/**
 * 证据链、假设、调用栈还引用着、这次却没写的编号：之前某一版里有就原样带回来（那时逐字核对过）。
 * 最近的一版优先；哪一版都没有的不管，由编号核对退回
 */
function bringBack(c: BugCase, list: Diagnosis[]): string {
  const have = new Set([
    ...[...c.quotes, ...c.codeRefs, ...c.logPlan, ...c.hypotheses].map((x) => x.id.trim()).filter(Boolean),
  ])
  const want = [
    ...c.chain.flatMap((x) => x.refs),
    ...c.hypotheses.flatMap((h) => h.refs),
    ...c.stack.flatMap((h) => h.refs),
    ...(c.stackFrom?.kind === 'trace' ? [c.stackFrom.trace] : []),
  ]
  const back: string[] = []
  for (const id of new Set(want.map((x) => x.trim()))) {
    if (!id || have.has(id)) continue
    for (const d of [...list].reverse()) {
      const q = d.quotes.find((x) => x.id === id)
      const r = d.codeRefs.find((x) => x.id === id)
      if (q) c.quotes.push(structuredClone(q))
      if (r) c.codeRefs.push(structuredClone(r))
      if (!q && !r) continue
      back.push(id)
      break
    }
  }
  return back.length ? `还引用着、这次没写的 ${back.join('、')} 已从之前的报告里带回来（不要了就把引用一起去掉）。` : ''
}

/** 改正草稿里的编号和标记，返回改了什么（写进回执）；没有要改的返回空数组 */
export function tidyCase(c: BugCase, list: Diagnosis[] = []): string[] {
  const filled = [
    // 整组都没写编号的是旧写法（按顺序当一条直线），不补
    ...(c.stack.some((h) => h.id.trim()) ? fillIds(c.stack, 'S') : []),
    ...fillIds(c.quotes, 'Q'),
    ...fillIds(c.codeRefs, 'C'),
  ]
  return [
    filled.length ? `没写编号的几项已补上：${filled.join('、')}。` : '',
    oneFault(c),
    fixHops(c),
    bringBack(c, list),
  ].filter(Boolean)
}
