/**
 * 展示规则注册表（ADR 0090）：一段回复收尾后，每样东西（一段话、一次工具调用、一条面板消息）留在外面还是收进折叠行。
 * 三档：pinned 必显（锁定，设置里也改不成折叠）、shown 显示、process 过程（收进相邻的折叠行）。
 * 内置规则在这里登记，插件经 registerDisplayRule 往同一张表里加（开放模块，shared/plugins/host-modules.json）。
 * 规则只看消息种类、工具和文字形式，不看文字意思（text-form.ts）。
 * 设计稿：项目共享目录 designs/防止重要信息被折叠-设计稿.md
 */
import type { TaskMessage, ToolUse } from '../schema'
import { isReport, textForm, type ReportPrefs } from './text-form'

export type DisplayLevel = 'pinned' | 'shown' | 'process'

/**
 * 一段回复拆出来的一块：
 * - text：Agent 的一段话（last 为这一段里最后一段话）
 * - proc：Agent 一条消息的思考和工具调用
 * - tool：其中单独一次工具调用（失败的、插件登记要显示的、还没办完的派单可以单独留在外面）
 * - note：Agent 以外的一条消息（面板结果、提醒、提问、对话间消息、派出子任务的记录）
 */
export type DisplayPiece =
  | { kind: 'text'; msg: TaskMessage; text: string; last: boolean }
  | { kind: 'proc'; msg: TaskMessage }
  | { kind: 'tool'; msg: TaskMessage; tool: ToolUse; index: number }
  | { kind: 'note'; msg: TaskMessage }

/** 判断时要的上下文：还没办完的派单（`消息 id#第几次工具调用`，派出子任务的系统消息记 -1） */
export interface DisplayCtx {
  open: ReadonlySet<string>
  /** 这次调用有没有插件登记的工具卡片（GameTest 跑测试那张这类），没有插件上下文的地方不传 */
  card?: (tool: ToolUse) => boolean
}

/** 设置 → 组件 →「折叠规则」里能调的（shared/component-style.ts 的 foldRules） */
export interface DisplayPrefs {
  report: ReportPrefs
  /** 报告以外的短话 */
  note: 'closed' | 'open'
  /** 思考、工具调用、面板结果和提醒 */
  process: 'closed' | 'open'
  /** 失败的工具调用：折叠行上计数，还是单独一行 */
  failed: 'tally' | 'line'
  /** 插件登记了卡片的工具调用（GameTest 跑测试的结果）：单独一行带卡片，还是收进折叠行 */
  cards: 'closed' | 'open'
}

export const DEFAULT_DISPLAY_PREFS: DisplayPrefs = {
  report: { chars: 200, listItems: 3, code: true },
  note: 'closed',
  process: 'closed',
  failed: 'tally',
  cards: 'open',
}

/**
 * 报告门槛能调的范围：只能往「更多算报告」的方向调，字数最多 500、列表最多 5 项，
 * 免得调到很大等于关掉保护（标题、表格一直算，不能关）
 */
export const REPORT_LIMITS = { chars: [100, 500], listItems: [2, 5] } as const

export interface DisplayRule {
  id: string
  /** 设置页上的名字和一句说明（中文原文，界面上用 t() 翻译；插件登记的自己带好翻译） */
  title: string
  desc: string
  /** pinned：必显，锁定；tunable：可调 */
  group: 'pinned' | 'tunable'
  /** 插件登记的写插件名，设置页上标出来 */
  source?: string
  /** 设置页上这条规则对应的可调项（foldRules 部件的项名），没有就只展示 */
  pref?: string
  match: (p: DisplayPiece, ctx: DisplayCtx, prefs: DisplayPrefs) => boolean
  level: (p: DisplayPiece, prefs: DisplayPrefs) => DisplayLevel
}

const keyOf = (msgId: string, tool: number) => `${msgId}#${tool}`
const pinned = (): DisplayLevel => 'pinned'
const isNote = (p: DisplayPiece) => p.kind === 'note'

/** 要人看的系统消息（报错、授权）：fold.ts 原来的 keptOut 第三支 */
const isError = (m: TaskMessage) => m.role === 'system' && !m.panel && !m.spawned?.length

const BUILTIN: DisplayRule[] = [
  {
    id: 'reply.report',
    title: '报告正文',
    desc: 'Agent 的话：够长，或带标题、表格、代码块、几项列表',
    group: 'pinned',
    match: (p, _ctx, prefs) => p.kind === 'text' && isReportText(p.text, prefs),
    level: pinned,
  },
  {
    id: 'reply.last',
    title: '每段最后一段话',
    desc: '一段回复收尾时说的最后一段话',
    group: 'pinned',
    match: (p) => p.kind === 'text' && p.last,
    level: pinned,
  },
  {
    id: 'ask',
    title: '要人回答',
    desc: '子对话的提问',
    group: 'pinned',
    match: (p) => isNote(p) && p.msg.panel === 'ask',
    level: pinned,
  },
  {
    id: 'watch',
    title: '等别的对话的结果',
    desc: '等的对话到了、等不到、超时，或你让它继续：决定它接下来做什么',
    group: 'pinned',
    match: (p) => isNote(p) && p.msg.panel === 'watch',
    level: pinned,
  },
  {
    id: 'peer',
    title: '对话之间的消息',
    desc: '父对话交代的、子对话上报的',
    group: 'pinned',
    match: (p) => isNote(p) && !!p.msg.peer,
    level: pinned,
  },
  {
    id: 'error',
    title: '报错和授权',
    desc: 'Agent 执行出错、授权卡',
    group: 'pinned',
    match: (p) => isNote(p) && isError(p.msg),
    level: pinned,
  },
  {
    id: 'dispatch.open',
    title: '没办完的派单',
    desc: '进行中的子对话、子任务、后台命令',
    group: 'pinned',
    match: (p, ctx) =>
      (p.kind === 'tool' && ctx.open.has(keyOf(p.msg.id, p.index))) ||
      (isNote(p) && !!p.msg.spawned?.length && ctx.open.has(keyOf(p.msg.id, -1))),
    level: pinned,
  },
  {
    id: 'reply.note',
    title: '短说明',
    desc: '报告以外的话（「我先读这两处」）',
    group: 'tunable',
    pref: 'note',
    match: (p) => p.kind === 'text',
    level: (_p, prefs) => (prefs.note === 'open' ? 'shown' : 'process'),
  },
  {
    id: 'tool.failed',
    title: '失败的工具调用',
    desc: '折叠行上标红计数；改成单独一行时留在外面',
    group: 'tunable',
    pref: 'failed',
    match: (p) => p.kind === 'tool' && !!p.tool.failed,
    level: (_p, prefs) => (prefs.failed === 'line' ? 'shown' : 'process'),
  },
  {
    id: 'tool.card',
    title: '插件的工具卡片',
    desc: '插件给工具调用画的结果卡片（GameTest 跑测试这类）',
    group: 'tunable',
    pref: 'cards',
    match: (p, ctx) => p.kind === 'tool' && !!ctx.card?.(p.tool),
    level: (_p, prefs) => (prefs.cards === 'open' ? 'shown' : 'process'),
  },
  {
    id: 'process',
    title: '干活的过程',
    desc: '思考、工具调用、面板结果和提醒',
    group: 'tunable',
    pref: 'process',
    match: (p) => p.kind !== 'text',
    level: (_p, prefs) => (prefs.process === 'open' ? 'shown' : 'process'),
  },
]

// 模块状态：接线，插件登记的规则（插件卸载时用 registerDisplayRule 返回的函数撤掉）
const plugins: DisplayRule[] = []

/**
 * 插件登记一条规则（例：UE 插件让 GameTest 跑测试的卡片默认显示）。
 * 插件规则只能把东西放到外面（shown / pinned），不能把内置的必显规则改成折叠：必显规则先判
 */
export function registerDisplayRule(rule: DisplayRule) {
  const at = plugins.findIndex((x) => x.id === rule.id)
  if (at >= 0) plugins.splice(at, 1)
  plugins.push(rule)
  return () => {
    const i = plugins.indexOf(rule)
    if (i >= 0) plugins.splice(i, 1)
  }
}

/** 设置页列的：内置必显、插件登记的、内置可调，按这个顺序 */
export function listDisplayRules(): DisplayRule[] {
  return [...BUILTIN.filter((r) => r.group === 'pinned'), ...plugins, ...BUILTIN.filter((r) => r.group === 'tunable')]
}

/** 这段话算不算报告（必显） */
export const isReportText = (text: string, prefs: DisplayPrefs = DEFAULT_DISPLAY_PREFS) =>
  isReport(textForm(text), clampReport(prefs.report))

/** 存下来的门槛超出范围时夹回来（手改了设置文件也一样） */
export function clampReport(p: ReportPrefs): ReportPrefs {
  const clamp = (v: number, [lo, hi]: readonly [number, number]) => Math.min(hi, Math.max(lo, v || lo))
  return {
    chars: clamp(p.chars, REPORT_LIMITS.chars),
    listItems: clamp(p.listItems, REPORT_LIMITS.listItems),
    code: p.code,
  }
}

/** 一块该怎么摆：必显规则先判（插件和设置都改不了），再插件，再内置可调；都不匹配算过程 */
export function levelOf(p: DisplayPiece, prefs: DisplayPrefs, ctx: DisplayCtx): DisplayLevel {
  for (const r of BUILTIN) if (r.group === 'pinned' && r.match(p, ctx, prefs)) return 'pinned'
  for (const r of plugins) if (r.match(p, ctx, prefs)) return r.level(p, prefs) === 'process' ? 'process' : 'shown'
  for (const r of BUILTIN) if (r.group === 'tunable' && r.match(p, ctx, prefs)) return r.level(p, prefs)
  return 'process'
}
