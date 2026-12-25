/**
 * 「从以前的对话里找」（ADR 0118 第 0 期）：把用户在以前对话里纠正过 Agent 的地方找出来，由用户勾哪些记成教训。
 *
 * 为什么要有它：教训以前只有两个来源——Agent 被纠正后自己记、用户在界面上手写。Agent 常常忘了记，用户没空手写，
 * 几个月的纠正都留在对话里没人用，下次照样再说一遍。
 *
 * 模型只做归类和写成一句规则；原话、日期、文件、命令都由面板从消息记录里取，对不上的丢掉（./find.ts）
 */
import { z } from 'zod'
import { EXP_BODY_MAX, EXP_PATHS_MAX, EXP_TITLE_MAX, EXPERIENCE_KINDS } from '../../experience.ts'
import { t } from '../../i18n.ts'
import { Currency } from '../../spend/line.ts'

/** 一次看多少个对话：先看最近的，不够再往前 */
export const HISTORY_BATCH = 50

/**
 * 用户说的这一句该归到哪：
 * rule 以后都这样做；place 只管某一处（定过的样子、取舍），只绑这处文件；fact 东西在哪、项目事实，记成经验；
 * known 技能、说明文件、已有教训里写着了，再记一遍没用；panel 面板、工具、测试步骤自己的毛病，记教训管不住；
 * once 只管那一次的
 */
export const HISTORY_KINDS = ['rule', 'place', 'fact', 'known', 'panel', 'once'] as const
export type HistoryKind = (typeof HISTORY_KINDS)[number]
/** 能记下来的三类：rule、place 记成教训，fact 记成经验 */
export const RECORDABLE: readonly HistoryKind[] = ['rule', 'place', 'fact']

/** 用户的一句原话，和它在哪个对话的哪条消息里（界面上点了能跳过去看） */
export const HistoryQuote = z.object({
  /** 说这句话的对话（可能是子对话） */
  task: z.string(),
  /** 顶层对话的标题：给人看在哪件事里说的 */
  title: z.string().default(''),
  msg: z.string(),
  at: z.string(),
  text: z.string(),
})
export type HistoryQuote = z.infer<typeof HistoryQuote>

/** 旧的在前，同一时刻的只留一句：同一条消息在分叉出去的对话里有一份一样的，算两次就成了「说过 2 次」 */
export const oneEach = (qs: HistoryQuote[]): HistoryQuote[] =>
  [...new Map(qs.map((q) => [q.at, q])).values()].sort((a, b) => (a.at < b.at ? -1 : 1))

/** 一个关键词最多多少字（和经验那边一样） */
export const KEYWORD_MAX = 30

/** 别处已经写着的那一段：label 是「lua-code-style 技能」「AGENTS.md」这种，text 是原文 */
const Written = z.object({ label: z.string(), text: z.string() })

export const HistoryItem = z.object({
  id: z.string(),
  kind: z.enum(HISTORY_KINDS),
  /** 一句话的规则（经验是标题） */
  title: z.string(),
  /** 展开说明 */
  rule: z.string().default(''),
  /** 说过几次就有几句，旧的在前 */
  quotes: z.array(HistoryQuote).min(1),
  /** 管哪些文件：相对项目根，都是那个对话里 Agent 真的读过、改过的 */
  paths: z.array(z.string()).default([]),
  /** 上面这些文件后来都删了、挪走了：记了也提醒不到，默认不勾，由用户改成现在的 */
  gone: z.boolean().optional(),
  /**
   * 模型写了只管哪些文件、命令，但在那次对话里一个都没见过（写在这里）：范围没核对上，默认不勾。
   * 不能悄悄当成「哪儿都适用」，那样每个新对话都会带上它
   */
  lost: z.array(z.string()).optional(),
  /** 管哪些命令：都是那个对话里真的跑过的，或者用户自己写的 */
  commands: z.array(z.string()).default([]),
  /** 记成经验时用 */
  expKind: z.enum(EXPERIENCE_KINDS).catch('locate').default('locate'),
  keywords: z.array(z.string()).default([]),
  /** panel 类：哪儿的毛病（「面板的收尾检查」） */
  who: z.string().default(''),
  /** 已经写在哪（kind 是 known 时有） */
  known: Written.optional(),
  /** 和说明文件、技能里写的相反：记下后要顺手改掉那边，不然两边打架 */
  against: Written.optional(),
  /** 用户后来又说了相反的话：这条是旧说法，默认不勾。写的是后来那一句 */
  opposite: HistoryQuote.optional(),
  state: z.enum(['new', 'recorded', 'dropped']).catch('new').default('new'),
  /** 记成了什么：教训 / 经验，和它的 id */
  as: z.object({ kind: z.enum(['lesson', 'experience']), id: z.string() }).optional(),
  /** 和别的合并过、对过已有规则了；没有的是整理那一步没跑完 */
  sorted: z.boolean().default(false),
  /** 用户自己改过写法：之后再合进来同一件事时不动它 */
  edited: z.boolean().optional(),
})
export type HistoryItem = z.infer<typeof HistoryItem>

/** 看过的一个顶层对话：at 是看到用户的哪一句为止，之后用户又说了话会再看新说的那几句 */
export const HistoryConv = z.object({
  id: z.string(),
  title: z.string().default(''),
  at: z.string().default(''),
  /** 没看完的原因：at 之后的没看成（一段一段看，前面看成的不用重看），用户点「再看一次」从那里接着看 */
  error: z.string().optional(),
})
export type HistoryConv = z.infer<typeof HistoryConv>

export const HistoryRun = z.object({
  at: z.string(),
  /** 谁找的（「供应商 · 模型」） */
  by: z.string().default(''),
  /** 这次打算看几个、看完了几个 */
  total: z.number().default(0),
  done: z.number().default(0),
  /** 没看完就停了：canceled 用户取消；failed 连着失败，不再往下发 */
  stop: z.enum(['canceled', 'failed']).optional(),
  /** 停下来的原因，或者整理那一步失败的原因 */
  error: z.string().optional(),
})
export type HistoryRun = z.infer<typeof HistoryRun>

/** 存盘的：数据目录 knowledge-history/<项目 id>.json，只在本机，不进项目 */
export const HistoryState = z.object({
  convs: z.array(HistoryConv).default([]),
  items: z.array(HistoryItem).default([]),
  /** 一共花了多少，按币种 */
  cost: z.partialRecord(Currency, z.number()).default({}),
  last: HistoryRun.optional(),
})
export type HistoryState = z.infer<typeof HistoryState>

/** 页面要的一份：存盘的加上「再找一次会怎样」 */
export interface HistoryView {
  items: HistoryItem[]
  last?: HistoryRun
  cost: HistoryState['cost']
  /** 已经看过几个对话 */
  seen: number
  /** 还没看的对话有几个；这次点了会看几个 */
  left: number
  next: number
  /** 没看成的 */
  failed: { id: string; title: string; error: string }[]
  /** 正在找：后台作业的 id（进度看后台作业） */
  running?: string
  /** 找这一次用谁（「供应商 · 模型」，或 CLI 的名字） */
  by: string
  /** 做不了的原因（没填密钥、供应商删了……） */
  blocked: string
  /** 接着找、再看一次、合并一次各大约花多少；没有单价、或者用账号额度时没有 */
  estimate: Partial<Record<HistoryScan['mode'], HistoryState['cost']>>
  /** 用 CLI 账号跑的：算在订阅额度里，不按量收钱 */
  account: boolean
  /** 哪个项目是面板的源代码：「去改面板」开到那里；没有时不给这个按钮 */
  panelProject?: string
}

/** 要看哪些：more 接着看没看过的；retry 只看上次没看成的；sort 只把没整理完的整理一遍 */
export const HistoryScan = z.object({ mode: z.enum(['more', 'retry', 'sort']) })
export type HistoryScan = z.infer<typeof HistoryScan>

const TITLE_MAX = 120
const RULE_MAX = 1500
const TEXT_MAX = 200

/** 改一条：内容（记之前改写法）、归到哪类、记错了 / 恢复 */
export const HistoryEdit = z.object({
  title: z.string().trim().min(1).max(TITLE_MAX).optional(),
  rule: z.string().trim().max(RULE_MAX).optional(),
  paths: z.array(z.string().trim().min(1).max(TEXT_MAX)).max(20).optional(),
  commands: z.array(z.string().trim().min(1).max(TEXT_MAX)).max(10).optional(),
  keywords: z.array(z.string().trim().min(1).max(KEYWORD_MAX)).max(8).optional(),
  kind: z.enum(HISTORY_KINDS).optional(),
  state: z.enum(['new', 'dropped']).optional(),
})
export type HistoryEdit = z.infer<typeof HistoryEdit>

/** 改成这样存不存得了：弹窗边写边提示，接口收到存不了的也回同一句。fact 是经验，比教训写得短 */
export function editProblems(e: HistoryEdit, fact = false): string[] {
  const out: string[] = []
  const long = (xs: string[] | undefined, max: number) => xs?.find((x) => x.length > max)?.slice(0, 40)
  const [title, rule, paths] = fact ? [EXP_TITLE_MAX, EXP_BODY_MAX, EXP_PATHS_MAX] : [TITLE_MAX, RULE_MAX, 20]
  if (e.title !== undefined && !e.title.trim()) out.push(t('标题不能为空'))
  if ((e.title ?? '').length > title) out.push(t('标题不超过 {n} 字', { n: title }))
  if ((e.rule ?? '').length > rule) out.push(t('说明不超过 {n} 字', { n: rule }))
  if ((e.paths ?? []).length > paths) out.push(t('路径最多 {n} 个', { n: paths }))
  if ((e.commands ?? []).length > 10) out.push(t('命令最多 {n} 个', { n: 10 }))
  if ((e.keywords ?? []).length > 8) out.push(t('关键词最多 {n} 个', { n: 8 }))
  const text = long(e.paths, TEXT_MAX) ?? long(e.commands, TEXT_MAX)
  if (text) out.push(t('「{text}…」太长了，每个不超过 {n} 字', { text, n: TEXT_MAX }))
  const word = long(e.keywords, KEYWORD_MAX)
  if (word) out.push(t('「{text}…」太长了，每个不超过 {n} 字', { text: word, n: KEYWORD_MAX }))
  return out
}
