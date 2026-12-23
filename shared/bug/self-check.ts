/**
 * Agent 亲手验证（自证，ADR 0092）：Agent 在现场（编辑器、PIE、单测、测试脚本）自己观察、构造复现、验证修复，
 * 一条一条记进档案的 selfChecks。这里放核对、「还没验到」的推导和「验证能不能合进修复确认」的判定，都是纯函数。
 *
 * 核对和 quotes 一样不信 Agent 抄的：refs 只认 quotes 里的 run / log（原文已逐字核对过）；
 * actual 写的关键值要在被引用原文所在的那次工具输出里找得到；跑脚本的结论（通过没有）由面板从测试报告取。
 * 不看回复文字（ADR 0041、0049）
 */
import type { BugCase, BugQuote, BugSelfCheck, Diagnosis } from './diagnosis-schema.ts'
import type { TaskMessage } from '../schema.ts'
import { isUnchecked } from './unchecked.ts'

type ToolRec = { name: string; output: string }

const ws = (s: string) => s.replace(/\s+/g, ' ').trim()
const short = (s: string, n = 40) => (s.length > n ? `${s.slice(0, n)}…` : s)
const areaKey = (v: string) => v.replace(/\s+/g, '').toLowerCase()

/** 对话里所有工具调用（名字 + 输出），按顺序 */
const toolsOf = (messages: TaskMessage[]): ToolRec[] =>
  messages.flatMap((m) =>
    (m.tools ?? [])
      .filter((x) => x.output)
      .map((x) => ({ name: (x.label || x.name || '').trim(), output: x.output ?? '' })),
  )

/** 一条 run 原文出自哪次工具调用：取最后一次（改后那次多半在后面） */
function sourceOf(q: BugQuote, tools: ToolRec[]): ToolRec | undefined {
  const want = ws(q.text)
  if (!want) return undefined
  for (let i = tools.length - 1; i >= 0; i--) if (ws(tools[i].output).includes(want)) return tools[i]
  return undefined
}

/**
 * actual 里要核对的关键值：键=值、引号里的字、两位以上的数字。
 * 单个数字（0、1）到处都是，核了也说明不了什么，不核
 */
export function keyValues(actual: string): string[] {
  const out = new Set<string>()
  let rest = actual
  for (const m of actual.matchAll(/([A-Za-z_][\w.]*)\s*[=:]\s*("[^"]*"|[^\s,;，；、）)]+)/g)) {
    out.add(`${m[1]}=${m[2].replace(/^"|"$/g, '')}`)
    rest = rest.replace(m[0], ' ')
  }
  for (const m of rest.matchAll(/["“「]([^"”」]{2,80})["”」]/g)) out.add(m[1])
  for (const m of rest.matchAll(/(?<![\w.])-?\d+(?:\.\d+)?(?![\w.])/g))
    if (m[0].replace('-', '').length >= 2) out.add(m[0])
  return [...out]
}

/** 工具输出归一成好比对的样子：JSON 的 "k": v、k: v、k = v 都变成 k=v */
const flat = (s: string) =>
  ws(s)
    .replace(/"([A-Za-z_][\w.]*)"\s*:\s*"([^"]*)"/g, '$1=$2')
    .replace(/"([A-Za-z_][\w.]*)"\s*:\s*/g, '$1=')
    .replace(/([A-Za-z_][\w.]*)\s*[=:]\s*/g, '$1=')

/** 键=值 只核值时：嵌套的 JSON 里键前面有路径（a.b.c），按最后一段键对 */
function hasValue(text: string, v: string): boolean {
  if (text.includes(v)) return true
  const kv = /^([A-Za-z_][\w.]*)=(.*)$/.exec(v)
  if (!kv) return false
  const key = kv[1].split('.').at(-1)!
  return text.includes(`${key}=${kv[2]}`)
}

/** 测试报告（JSON，带 succeeded）里的结论：取不到返回 undefined */
export function scenarioOf(output: string): BugSelfCheck['scenario'] {
  const s = output.trim()
  const start = s.indexOf('{')
  if (start < 0) return undefined
  try {
    const r = JSON.parse(s.slice(start)) as Record<string, unknown>
    if (typeof r.succeeded !== 'boolean') return undefined
    const pick = (k: string) => (typeof r[k] === 'string' ? (r[k] as string).slice(0, 300) : '')
    return {
      name: pick('name') || pick('scenario'),
      succeeded: r.succeeded,
      outcome: pick('outcome'),
      run: pick('runId') || pick('job'),
    }
  } catch {
    return undefined
  }
}

/** 工具输出里写着的世界 / 地图（UE 工具的结果带 world、map）：面板按它标环境，不信 Agent 写的 */
function worldOf(output: string): string {
  const m = /"(?:world|map)"\s*:\s*"([^"]{1,300})"/.exec(output)
  return m ? m[1] : ''
}

/** 和之前某一版里一模一样的一条：那时已核对过，沿用时不再重核（工具输出可能被压缩掉了） */
const acceptedBefore = (v: BugSelfCheck, list: Diagnosis[]) => {
  const key = JSON.stringify({ ...v, tools: [], scenario: undefined })
  return list.some((d) =>
    (d.selfChecks ?? []).some((x) => x.id === v.id && JSON.stringify({ ...x, tools: [], scenario: undefined }) === key),
  )
}

/**
 * 交报告时核对自证、补上面板取的字段（resolveSources 调）：改的是草稿 c。
 * 返回给 Agent 的话：所有问题一次列全（docs/lessons/bug-report-checks.md），没问题返回空
 */
export function resolveSelfChecks(
  c: BugCase,
  ctx: { list: Diagnosis[]; messages: TaskMessage[]; carried?: boolean },
  notes: string[],
): string {
  if (!c.selfChecks.length) return ''
  const quotes = new Map(c.quotes.map((q) => [q.id, q]))
  const hops = new Set(c.stack.map((h) => h.id).filter(Boolean))
  let tools: ToolRec[] | undefined
  const bad: string[] = []
  const seen = new Set<string>()
  for (const v of c.selfChecks) {
    const name = v.id || v.proves.slice(0, 20)
    if (!v.id.trim()) {
      bad.push('selfChecks 每一条都要写 id（V1、V2…）。')
      continue
    }
    if (seen.has(v.id)) bad.push(`${v.id} 重复了：一条自证一个编号。`)
    seen.add(v.id)
    if (ctx.carried && acceptedBefore(v, ctx.list)) continue
    if (!v.proves.trim()) bad.push(`${name} 没写 proves（证明什么，一句话）。`)
    const unknownHop = v.hops.filter((h) => !hops.has(h))
    if (unknownHop.length) bad.push(`${name} 的 hops 写了调用栈里没有的跳：${unknownHop.join('、')}。`)
    if (!v.refs.length) {
      bad.push(
        `${name} 没写 refs：自证要引用原文。先把那次工具输出原样复制进 quotes（kind: run，日志写 kind: log），再在 refs 写编号。`,
      )
      continue
    }
    const refs = v.refs.map((r) => quotes.get(r))
    const missing = v.refs.filter((r, i) => !refs[i])
    if (missing.length) {
      bad.push(`${name} 引用的 ${missing.join('、')} 在 quotes 里没有。`)
      continue
    }
    const weak = refs.filter((q) => q!.kind === 'note').map((q) => q!.id)
    if (weak.length) {
      bad.push(`${name} 引用的 ${weak.join('、')} 是描述（kind: note），不能当自证的依据：引用命令输出或日志原文。`)
      continue
    }
    tools ??= toolsOf(ctx.messages)
    const src = refs.map((q) => (q!.kind === 'run' ? sourceOf(q!, tools!) : undefined))
    v.tools = [...new Set(src.map((s) => s?.name ?? '').filter(Boolean))]
    // 关键值在原文、或原文所在的整段工具输出里找（原文只摘了几行，值常在旁边）
    const hay = flat([...refs.map((q) => q!.text), ...src.map((s) => s?.output ?? '')].join('\n'))
    const lost = keyValues(v.actual).filter((k) => !hasValue(hay, flat(k)))
    if (lost.length)
      bad.push(
        `${name} 的 actual 写的 ${lost.map((x) => `「${short(x)}」`).join('、')} 在引用的原文（${v.refs.join('、')}）和它所在的工具输出里找不到：照输出原样写关键值，或补上能证明它的那次输出。`,
      )
    const world = src.map((s) => (s ? worldOf(s.output) : '')).find(Boolean)
    if (world) {
      if (v.env?.map && v.env.map !== world)
        notes.push(`${v.id} 的环境按工具输出改成了 ${world}（你写的是 ${v.env.map}）。`)
      v.env = { kind: v.env?.kind ?? 'other', map: world }
    }
    if (v.method === 'script') {
      const sc = src.map((s) => (s ? scenarioOf(s.output) : undefined)).find(Boolean)
      if (!sc) {
        bad.push(
          `${name} 写的是 method: script，但引用的输出里没有测试报告的结论（succeeded）：引用跑脚本那次的输出（run 原样复制报告里的几行）。`,
        )
        continue
      }
      v.scenario = sc
      if (v.verdict === 'red' && sc.succeeded)
        bad.push(`${name} 标的是改前如期失败（red），但报告里 succeeded 是 true：这次脚本跑通了，拦不住这个 Bug。`)
      if (v.verdict === 'green' && !sc.succeeded)
        bad.push(
          `${name} 标的是改后通过（green），但报告里 succeeded 是 false${sc.outcome ? `（${sc.outcome}）` : ''}。`,
        )
    } else v.scenario = undefined
  }
  if (!bad.length) return ''
  return bad.length === 1
    ? `自证（selfChecks）核对没过：${bad[0]}`
    : `自证（selfChecks）核对没过，${bad.length} 处：\n${bad.map((b, i) => `${i + 1}. ${b}`).join('\n')}`
}

/** 「还没验到」：调用栈没被真实流程走过的跳、没有验证记录的影响面、出错条件是造出来的 */
export type SelfGaps = {
  hops: { id: string; fn: string }[]
  areas: string[]
  /** 出错条件是构造的（inject），又没有真实流程或脚本走过：列 V 编号 */
  constructed: string[]
}

/** 有没有缺口 */
export const hasGaps = (g: SelfGaps) => !!(g.hops.length || g.areas.length || g.constructed.length)

/**
 * 影响面：这一版自己写了就用它的，没写就用之前最近一版写了的（方案那一版）。
 * 不引 phase.ts 的 lastPlan：phase.ts 的提示词要用这里的缺口，互相引用会成环
 */
const impactAreas = (d: Diagnosis, list: Diagnosis[]) =>
  ((d.impact?.length ? d : [...list].reverse().find((x) => x.impact?.length))?.impact ?? [])
    .map((x) => x.area.trim())
    .filter(Boolean)

/**
 * 按调用栈每一跳、方案影响面每一条看有没有自证覆盖（设计稿 4.1）。
 * flow / script 走的是整条链；direct / inject 只覆盖写了的那几跳和它们往下的；side 旁支不算
 */
export function selfGaps(d: Diagnosis, list: Diagnosis[] = [d]): SelfGaps {
  const checks = d.selfChecks ?? []
  const real = checks.some((v) => (v.method === 'flow' || v.method === 'script') && v.verdict !== 'fail')
  const stack = (d.stack ?? []).filter((h) => h.id && h.role !== 'side')
  const covered = new Set<string>()
  if (!real) {
    const kids = new Map<string, string[]>()
    for (const h of stack) kids.set(h.parent, [...(kids.get(h.parent) ?? []), h.id])
    const walk = (id: string) => {
      if (covered.has(id)) return
      covered.add(id)
      for (const k of kids.get(id) ?? []) walk(k)
    }
    for (const v of checks) for (const h of v.hops) walk(h)
  }
  const hops = real ? [] : stack.filter((h) => !covered.has(h.id)).map((h) => ({ id: h.id, fn: h.fn }))
  const done = new Set([
    ...checks.flatMap((v) => v.areas).map(areaKey),
    ...(d.result?.impactChecks ?? []).filter((x) => x.output.trim() || x.command.trim()).map((x) => areaKey(x.area)),
  ])
  const areas = impactAreas(d, list).filter((a) => !done.has(areaKey(a)))
  const constructed = real ? [] : checks.filter((v) => v.method === 'inject').map((v) => v.id)
  return { hops, areas, constructed }
}

/**
 * 脚本自证闭环（ADR 0092，用户 2026-12-02 定第 1 条）：测试脚本改前如期失败、改后通过（面板从报告取的结论），
 * 影响面都有自证或验证记录。成立时用户确认修复就同时算验证通过，和回归测试命令复核通过一样合进修复确认
 */
export function selfVerified(d: Diagnosis, list: Diagnosis[] = [d]): boolean {
  // 没通过面板核对、原样交给用户看的一版：自证记录没核过，不能当成验证通过
  if (isUnchecked(d)) return false
  const s = (d.selfChecks ?? []).filter((v) => v.method === 'script' && v.scenario)
  // red 就是改前、green 就是改后（when 是给人看的，不拿来判）
  const red = s.some((v) => v.verdict === 'red' && v.scenario!.succeeded === false)
  const green = s.some((v) => v.verdict === 'green' && v.scenario!.succeeded === true)
  return red && green && !selfGaps(d, list).areas.length
}

/** 给 Agent 的一句缺口（不翻译）：修复确认后、用户跳过验证时写进交给它的话；没记过自证时空 */
export function gapsText(d: Diagnosis, list: Diagnosis[] = [d]): string {
  if (!(d.selfChecks ?? []).length) return ''
  const g = selfGaps(d, list)
  return [
    g.hops.length ? `调用栈 ${g.hops.map((h) => h.id).join('、')} 没在真实流程里走过` : '',
    g.constructed.length ? `出错条件是构造的（${g.constructed.join('、')}），真实环境里怎么出现的没验证` : '',
    g.areas.length ? `影响面没有验证记录：${g.areas.join('、')}` : '',
  ]
    .filter(Boolean)
    .join('；')
}
