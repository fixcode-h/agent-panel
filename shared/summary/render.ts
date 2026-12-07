/**
 * 工作总结报告的正文：用采纳的分项按固定模板拼 Markdown，另给一份贴进聊天工具用的纯文本（ADR 0065）。
 *
 * 模板按「别人一眼看出今天做了什么、做到哪、靠不靠谱、要不要他配合」排：
 * 概要一句 → 需求（思路、做法、进展、关键代码）→ 问题（现象、原因、修复、关键代码）→ 遗留与风险 → 需要协助；
 * 明天计划默认不写，关键代码默认跟在条目里（ADR 0101，设置里可改回 ADR 0065 的老样子）。
 * 只在节和节之间空一行，条目内部不空行：日报常贴进企业微信 / 飞书，空行和多层标题会把一屏撑得只剩两三条。
 *
 * 纯逻辑；标题（日期）在 shared/summary/index.ts 的 renderReport 里算好传进来，这里不碰时间
 */
import type { SummaryEntry } from './index.ts'
import { codeBlock, splitPoints, type SummaryCode } from './code.ts'
import { DEFAULT_SUMMARY_LAYOUT, type SummaryLayout } from './layout.ts'

/**
 * 去掉一眼就像 AI 写的符号：加粗、反引号、破折号，压掉多余空白（ADR 0043）。
 * 只做确定无害的替换，不改写句子；口吻靠「每日工作总结」角色的写法规则
 */
export function plainText(s: string) {
  return s
    .replace(/\*\*(.+?)\*\*/g, '$1')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/\s*(——|—|--)\s*/g, '，')
    .replace(/[ \t]+/g, ' ')
    .replace(/\s*\n\s*/g, ' ')
    .trim()
}

/** 一句话收尾：没有句末标点就补「。」，几句连写时不会粘在一起 */
const sentence = (s: string) => {
  const x = plainText(s)
  return !x || /[。！？.!?；;）)」]$/.test(x) ? x : `${x}。`
}

/** 条目标题：去掉 AI 符号和句末标点（标题不是句子） */
const headline = (s: string) => plainText(s).replace(/[。.；;]+$/, '')

/** 一个标签下最多几点连成一句写在同一行；再多就换成下一级编号，一行太长没法读 */
const INLINE_POINTS = 3

/**
 * 条目下的一行「- 标签：内容」：几点连成一句；点太多时标签单独一行，下面一级编号。
 * pad 是条目内容的缩进（和「1. 」「10. 」的宽度对齐，否则第 10 条起的子项会脱离条目）
 */
function labeled(pad: string, label: string, text: string): string[] {
  const list = splitPoints(text).map(sentence).filter(Boolean)
  if (!list.length) return []
  if (list.length <= INLINE_POINTS) return [`${pad}- ${label}：${list.join('')}`]
  return [`${pad}- ${label}：`, ...list.map((x, i) => `${pad}  ${i + 1}. ${x}`)]
}

/** 需求还在做 / 问题没修好 */
const unfinished = (x: SummaryEntry) => (x.kind === 'need' ? x.status === 'doing' : !x.fix.trim())

/** 条目标题后的括号：状态，有单子时跟在后面 */
function tag(x: SummaryEntry) {
  const state = x.kind === 'need' ? (unfinished(x) ? '进行中' : '已完成') : unfinished(x) ? '未解决' : '已修复'
  return `（${[state, x.link.trim()].filter(Boolean).join(' · ')}）`
}

/** 这一条在报告里带哪些关键代码：没修好的问题不带；需求按设置「需求带关键代码」 */
export function entryCode(x: SummaryEntry, layout: SummaryLayout) {
  if (x.kind === 'bug') return unfinished(x) ? [] : x.code
  return layout.needCode ? x.code : []
}

/** 2026-12-02 → 12/2：进展里的日期，同一份报告里不会跨年 */
const shortDay = (day: string) => {
  const m = /^\d{4}-(\d{2})-(\d{2})$/.exec(day)
  return m ? `${Number(m[1])}/${Number(m[2])}` : day
}

/** 进展一行：几天连成一句「12/2 …；12/4 …」，多了换下一级编号 */
function progressLines(pad: string, x: SummaryEntry): string[] {
  const list = x.progress.map(
    (p) => `${p.day ? `${shortDay(p.day)} ` : ''}${plainText(p.text).replace(/[。；;]+$/, '')}`,
  )
  if (!list.length) return []
  if (list.length <= INLINE_POINTS) return [`${pad}- 进展：${list.join('；')}。`]
  return [`${pad}- 进展：`, ...list.map((p, i) => `${pad}  ${i + 1}. ${p}。`)]
}

/**
 * 关键代码跟在条目里（ADR 0101）：「- 关键代码：`文件`」下面紧接代码块，缩进到列表项里，前后不空行。
 * 几段时标签后面带序号
 */
function codeLines(pad: string, code: SummaryCode[]): string[] {
  return code.flatMap((c, i) => {
    const [first, ...rest] = codeBlock({ ...c, file: '' })
    const label = `${pad}- 关键代码${code.length > 1 ? ` ${i + 1}` : ''}：${c.file ? `\`${c.file}\`` : ''}`
    // 代码块里的每一行都缩进到列表项下面，Markdown 才认它属于这一条
    const block = [first, ...rest].flatMap((l) => l.split('\n')).map((l) => (l ? `${pad}  ${l}` : l))
    return [label.trimEnd(), ...block]
  })
}

/** 附录里的编号：appendix 模式下带关键代码的条目有，按条目在报告里的顺序数 */
type Appendix = Map<string, number>

interface Ctx {
  layout: SummaryLayout
  appendix: Appendix
  week: boolean
  /** 复制时关掉「带关键代码」：条目里不写代码 */
  noCode?: boolean
}

/** 一条需求或问题：编号标题 + 缩进的几行，条目内部不空行 */
function entryLines(x: SummaryEntry, n: number, ctx: Ctx): string[] {
  const { layout, appendix } = ctx
  const pad = ' '.repeat(String(n).length + 2)
  const head = `${n}. ${headline(x.title)}${tag(x)}`
  const ref = appendix.get(x.id)
  const inline = layout.codePlace === 'inline' && !ctx.noCode ? codeLines(pad, entryCode(x, layout)) : []
  if (x.kind === 'need')
    return [
      head,
      ...(layout.approach ? labeled(pad, '思路', x.approach) : []),
      ...labeled(pad, ref ? `做法（代码见附 ${ref}）` : '做法', x.content),
      ...(layout.progress ? progressLines(pad, x) : []),
      ...labeled(pad, '验证', x.verify),
      ...labeled(pad, '影响', x.impact),
      ...inline,
    ]
  const fixed = !unfinished(x)
  return [
    head,
    ...labeled(pad, '现象', x.symptom),
    ...labeled(pad, '原因', x.cause),
    ...(fixed ? labeled(pad, ref ? `修复（代码见附 ${ref}）` : '修复', x.fix) : []),
    ...(fixed ? labeled(pad, '验证', x.verify) : []),
    ...labeled(pad, '影响', x.impact),
    ...inline,
  ]
}

/** 一节：标题紧跟条目，没内容的节整节不写（keep 为真时只留标题，给用户自己填） */
const section = (head: string, lines: string[], keep = false) =>
  lines.length || keep ? [[`## ${head}`, ...lines]] : []

/** 「- 标题：内容」一行，内容几点连成一句 */
const bullet = (title: string, text: string) => {
  const s = splitPoints(text).map(sentence).join('')
  return s ? [`- ${headline(title)}：${s}`] : []
}

/** 开头的概要：按分项直接数（不让 CLI 写，免得数字和下面对不上） */
export function overview(items: SummaryEntry[], week: boolean) {
  const needs = items.filter((x) => x.kind === 'need')
  const bugs = items.filter((x) => x.kind === 'bug')
  const doing = needs.filter(unfinished).length
  const open = bugs.filter(unfinished).length
  const help = items.filter((x) => x.help.trim()).length
  const parts = [
    needs.length - doing && `完成需求 ${needs.length - doing} 项`,
    doing && `${doing} 项需求还在做`,
    bugs.length - open && `修好问题 ${bugs.length - open} 个`,
    open && `${open} 个问题还在查`,
    help && `需要协助 ${help} 项`,
  ].filter(Boolean)
  return `${week ? '本周' : '今天'}${parts.join('，')}。`
}

/** 需求先写做完的、再写进行中的；问题先写修好的、再写没修好的（稳定排序：同一状态里保持 CLI 给的顺序） */
export function orderedEntries(items: SummaryEntry[], kind: SummaryEntry['kind']) {
  return items.filter((x) => x.kind === kind).sort((a, b) => Number(unfinished(a)) - Number(unfinished(b)))
}

/**
 * 用采纳的分项拼报告正文（ADR 0065 的紧凑排版 + ADR 0101 的整合）：
 * - 需求写思路、做法、按天进展；问题写现象、原因、修复；关键代码默认跟在条目里（设置可改回附录）；
 * - 只有节和节之间空一行，条目内部、代码块前后都不空；没内容的节整节不写（计划节按设置可以留标题）；
 * - 遗留与风险只汇总各条目的遗留，没修好的问题已经在「问题」里标了「未解决」，不再重复一句。
 */
export function renderReportBody(input: {
  heading: string
  week: boolean
  items: SummaryEntry[]
  layout?: SummaryLayout
}): string {
  const { items } = input
  const layout = input.layout ?? DEFAULT_SUMMARY_LAYOUT
  if (!items.length) return `# ${input.heading}\n\n没有可写的内容。\n`
  const needs = orderedEntries(items, 'need')
  const bugs = orderedEntries(items, 'bug')
  const appendix: Appendix = new Map()
  if (layout.codePlace === 'appendix')
    for (const x of [...needs, ...bugs]) if (entryCode(x, layout).length) appendix.set(x.id, appendix.size + 1)
  const ctx: Ctx = { layout, appendix, week: input.week }
  const code = [...needs, ...bugs]
    .filter((x) => appendix.has(x.id))
    .map((x) =>
      [`附 ${appendix.get(x.id)} · ${headline(x.title)}`, ...entryCode(x, layout).flatMap(codeBlock)].join('\n'),
    )
  const blocks = [
    [`# ${input.heading}`],
    [overview(items, input.week)],
    ...section(
      '需求',
      needs.flatMap((x, i) => entryLines(x, i + 1, ctx)),
    ),
    ...section(
      '问题',
      bugs.flatMap((x, i) => entryLines(x, i + 1, ctx)),
    ),
    ...section(
      '遗留与风险',
      items.flatMap((x) => bullet(x.title, x.remaining)),
    ),
    ...section(input.week ? '下周计划' : '明天计划', [], layout.keepPlan),
    ...section(
      '需要协助',
      items.flatMap((x) => bullet(x.title, x.help)),
    ),
    // 附录的几段代码各自一块，块之间不空行（文件名那一行已经隔开了）
    ...(code.length ? [['## 附：关键代码', code.join('\n')]] : []),
  ]
  return `${blocks.map((b) => b.join('\n')).join('\n\n')}\n`
}

/**
 * 只拼某一类（复制「只复制需求 / 只复制问题」、单条复制用）：标题和那一节，不带概要和其他节
 */
export function renderEntries(input: {
  heading?: string
  items: SummaryEntry[]
  kind?: SummaryEntry['kind']
  layout?: SummaryLayout
  /** 带不带关键代码，默认带（复制菜单的「带关键代码」） */
  code?: boolean
}): string {
  const layout = input.layout ?? DEFAULT_SUMMARY_LAYOUT
  const ctx: Ctx = {
    layout: { ...layout, codePlace: 'inline' },
    appendix: new Map(),
    week: false,
    noCode: input.code === false,
  }
  const kinds = input.kind ? [input.kind] : (['need', 'bug'] as const)
  const blocks = [
    ...(input.heading ? [[`# ${input.heading}`]] : []),
    ...kinds.flatMap((k) =>
      section(
        k === 'need' ? '需求' : '问题',
        orderedEntries(input.items, k).flatMap((x, i) => entryLines(x, i + 1, ctx)),
      ),
    ),
  ]
  return `${blocks.map((b) => b.join('\n')).join('\n\n')}\n`
}

/**
 * 去掉正文里的关键代码（复制时关了「带关键代码」）：「- 关键代码…」那一行和紧跟的代码块、「## 附：关键代码」整节、
 * 「（代码见附 N）」的指引。按正文做而不是按分项重拼，用户手改过的原文也照样保留
 */
export function stripCode(md: string): string {
  const out: string[] = []
  let fence = ''
  let skip = false
  let appendix = false
  for (const line of md.replace(/\r\n/g, '\n').split('\n')) {
    const f = line.match(/^\s*(`{3,}|~{3,})/)
    if (fence) {
      if (f && f[1][0] === fence[0] && f[1].length >= fence.length) fence = ''
      if (!skip && !appendix) out.push(line)
      if (!fence) skip = false
      continue
    }
    if (/^#{1,6}\s/.test(line)) appendix = /^##\s+附[：:]\s*关键代码/.test(line)
    if (appendix) continue
    if (/^\s*[-*]\s+关键代码/.test(line)) {
      skip = true
      continue
    }
    if (f) {
      fence = f[1]
      if (!skip) out.push(line)
      continue
    }
    skip = false
    out.push(line.replace(/（代码见附 \d+）/g, ''))
  }
  return `${out
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()}\n`
}

const CN_NUM = ['一', '二', '三', '四', '五', '六', '七', '八', '九', '十', '十一', '十二']

/**
 * 报告的纯文本版：贴进企业微信、飞书、邮件这些不渲染 Markdown 的地方。
 * 一级标题去掉 #，二级标题换成「一、」「二、」，三级标题去掉 #，去掉加粗和反引号；
 * 代码块去掉围栏、整块缩进四格；连续空行压成一行。用户手改过的正文也按同样的规则转
 */
export function reportPlainText(md: string): string {
  const out: string[] = []
  let fence = ''
  let sec = 0
  for (const line of md.replace(/\r\n/g, '\n').split('\n')) {
    const f = line.match(/^\s*(`{3,}|~{3,})/)
    if (fence) {
      if (f && f[1][0] === fence[0] && f[1].length >= fence.length) fence = ''
      else out.push(`    ${line}`)
      continue
    }
    if (f) {
      fence = f[1]
      continue
    }
    const plain = line.replace(/\*\*(.+?)\*\*/g, '$1').replace(/`([^`]*)`/g, '$1')
    const h = plain.match(/^(#{1,6})\s+(.*)$/)
    if (!h) out.push(plain)
    else if (h[1].length === 2) out.push(`${CN_NUM[sec++] ?? sec}、${h[2]}`)
    else out.push(h[2])
  }
  return `${out
    .join('\n')
    .replace(/[ \t]+$/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim()}\n`
}
