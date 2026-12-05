/**
 * 一段回复收尾后怎么摆（ADR 0090「只折过程，不折话」）：把这一段拆成块（话、思考和工具、单次工具调用、面板消息），
 * 每块按展示规则注册表（shared/display-rules）定档：必显 / 显示的留在原位，相邻的过程合成一行折叠条。
 * 不再按位置挑「总结」「结尾」：报告在哪儿出现就在哪儿显示，回复收尾、切段、用户发了下一条消息都不改变摆法。
 * 界面（FoldedRun / ChatReply）直接用这里的结果，规则都能单独测。
 * 设计稿：项目共享目录 designs/防止重要信息被折叠-设计稿.md
 */
import type { TaskMessage, ToolUse } from '@shared/schema'
import { t } from '@shared/i18n'
import { stripToolMarkup } from '@shared/task'
import { compValue, type ComponentStyle } from '@shared/component-style'
import {
  DEFAULT_DISPLAY_PREFS,
  levelOf,
  type DisplayCtx,
  type DisplayPiece,
  type DisplayPrefs,
} from '@shared/display-rules/registry'
import { grantNotes } from '@shared/grants/notes'
import { panelCallName, toolView } from './tasks'
import { toolRole } from './fold-roles'
import { dispatchKey, dispatchesOf, type Dispatch } from './fold-dispatch'

export { addFoldCut, foldCuts, markFold, segOpenOf, splitFolds, toggleSegOpen } from './fold-state'

/** 正文里显示的文字：模型当成文字说出来的工具调用写法去掉，那些在工具的折叠块里已经有了 */
export const replyText = (m: TaskMessage) => (m.role === 'agent' ? stripToolMarkup(m.text) : m.text)

/**
 * 整条留在外面、照原样画的消息：报错、子对话的提问、对话之间收发的消息。
 * 和注册表里 ask / peer / error 三条必显规则同一口径（Agent 自己发的对话间消息也整条画）
 */
export const keptOut = (m: TaskMessage) =>
  m.panel === 'ask' || !!m.peer || (m.role === 'system' && !m.panel && !m.spawned?.length)

/** 文件路径只留文件名：折叠行里放得下两三个 */
const baseName = (p: string) => p.trim().split(/[\\/]/).filter(Boolean).pop() ?? p.trim()

/**
 * 折叠起来的那部分做了什么，和 Claude Code 一样按动作归总成一句：读了几个文件、改了哪些文件、跑了几条命令。
 * 改的文件不多时直接写文件名，一眼看出这段回复动了哪里；失败的调用单独标出来。
 * skip 里的工具（留在外面的派单、单独一行的失败调用）不算：它们在外面自己有一行
 */
function processBrief(process: TaskMessage[], helpers: number, notes: number, skip: Set<string>) {
  const tools = process.flatMap((m) =>
    m.tools.flatMap((x, k) => {
      if (skip.has(dispatchKey(m.id, k))) return []
      const v = toolView(x)
      return v ? [{ tool: v.tool, call: panelCallName(x), failed: !!x.failed }] : []
    }),
  )
  const files = (kind: ToolUse['kind']) =>
    new Set(
      tools
        .filter((x) => x.tool.kind === kind)
        .map((x) => x.tool.label.trim())
        .filter(Boolean),
    )
  const count = (kind: ToolUse['kind']) => tools.filter((x) => x.tool.kind === kind).length
  const calls = (...names: string[]) => tools.filter((x) => names.includes(x.call)).length
  const read = files('read').size || count('read')
  const edited = [...files('edit')]
  const edits = edited.length || count('edit')
  const newChild = calls('create_conversation')
  // 启动失败的（例如工作流名字不对）没有起出运行，只算进末尾的「n 次失败」
  const runs = tools.filter((x) => x.call === 'start_workflow' && !x.failed).length
  const resend = calls('send_to_conversation')
  // 别的工具（插件和别家 MCP、面板的协调工具）按显示名归总：只写「其他操作」看不出做了什么（用户 2026-12-05 截图）
  const others = tools.filter(
    (x) =>
      !['read', 'edit', 'run', 'search', 'web'].includes(x.tool.kind) &&
      !['create_conversation', 'start_workflow', 'send_to_conversation'].includes(x.call),
  )
  const named = otherNames(others.map((x) => x.tool.name?.trim() ?? ''))
  const thoughts = process.filter((m) => m.thinking?.trim()).length
  const parts = [
    read && t('查看 {n} 个文件', { n: read }),
    edits &&
      (edited.length && edited.length <= 2
        ? t('修改 {files}', { files: edited.map(baseName).join(t('、')) })
        : t('修改 {n} 个文件', { n: edits })),
    count('run') && t('运行 {n} 条命令', { n: count('run') }),
    count('search') && t('搜索 {n} 次', { n: count('search') }),
    count('web') && t('查阅网页 {n} 次', { n: count('web') }),
    newChild && t('新开 {n} 个子对话', { n: newChild }),
    runs && t('启动 {n} 个工作流', { n: runs }),
    resend && t('交回子对话 {n} 次', { n: resend }),
    helpers && t('派出 {n} 个子任务', { n: helpers }),
    ...named,
    thoughts && t('思考 {n} 次', { n: thoughts }),
    notes && t('{n} 段说明', { n: notes }),
  ].filter((x): x is string => !!x)
  return { parts, failed: tools.filter((x) => x.tool.failed).length }
}

/** 折叠行上最多写几种工具的名字，再多的合成「其他操作」 */
const MAX_NAMED = 3

/** 别的工具按名字数次数：种类不多时都写名字（「执行 Lua 5 次」），多了只写最常用的几种，剩下的算「其他操作」 */
function otherNames(names: string[]) {
  const count = new Map<string, number>()
  let anon = 0
  for (const n of names) {
    if (n) count.set(n, (count.get(n) ?? 0) + 1)
    else anon++
  }
  const sorted = [...count].sort((a, b) => b[1] - a[1])
  const shown = sorted.length > MAX_NAMED ? sorted.slice(0, MAX_NAMED - 1) : sorted
  const rest = anon + sorted.slice(shown.length).reduce((n, [, c]) => n + c, 0)
  return [
    ...shown.map(([name, n]) => t('{name} {n} 次', { name, n })),
    ...(rest ? [t('其他操作 {n} 次', { n: rest })] : []),
  ]
}

/**
 * 摆出来的一项，按时间顺序：
 * - agent：Agent 一条消息里留在外面的部分（只有话，或思考和工具都显示时整条），msg 已经裁好
 * - kept：留在外面的面板消息（整条画），或者某条消息里单独留在外面的工具调用（还没办完的派单、单独一行的失败）
 * - fold：一行折叠条，msgs 是折进去的部分（裁好的消息，点开时就地画），parts 是行上写的归总
 */
export type FoldItem =
  | { kind: 'agent'; msg: TaskMessage }
  | { kind: 'kept'; msg: TaskMessage; note: boolean; spawned: boolean; tools: number[] }
  | { kind: 'fold'; msgs: TaskMessage[]; parts: string[]; failed: number; show: boolean }

export interface FoldLayout {
  /** 还没有带正文的回复：整段照常显示 */
  flat: boolean
  items: FoldItem[]
  /** 还没办完的派单（key） */
  open: Set<string>
}

/** 设置 → 组件 →「折叠规则」里存的值（没改过的用默认） */
export function displayPrefs(style?: ComponentStyle): DisplayPrefs {
  if (!style) return DEFAULT_DISPLAY_PREFS
  const v = (prop: string) => compValue(style, 'foldRules', prop)
  return {
    report: {
      chars: Number(v('reportChars')) || 200,
      listItems: Number(v('reportList')) || 3,
      code: !!v('reportCode'),
    },
    note: v('note') === 'open' ? 'open' : 'closed',
    process: v('process') === 'open' ? 'open' : 'closed',
    failed: v('failed') === 'line' ? 'line' : 'tally',
    cards: v('cards') === 'closed' ? 'closed' : 'open',
  }
}

/** 一条消息裁成只剩某几样：留在外面的部分、折进去的部分各画各的 */
function slice(m: TaskMessage, keep: { text: boolean; proc: boolean }): TaskMessage {
  if (keep.text && keep.proc) return m
  return keep.proc ? { ...m, text: '' } : { ...m, thinking: '', thinkingMs: undefined, modelMs: undefined, tools: [] }
}

const hasProc = (m: TaskMessage) => !!m.thinking?.trim() || m.tools.length > 0 || !!m.modelMs

interface Pending {
  msgs: TaskMessage[]
  notes: number
  skip: Set<string>
}

/**
 * 一段消息怎么摆（ADR 0090）。判断只看消息种类、工具和文字形式，不看文字意思（ADR 0041 / 0049）。
 * isOpen：这次派单还没办完（没有派单上下文的地方都当办完了）；prefs：设置里的折叠规则；
 * card：这次调用有没有插件登记的工具卡片（有的话按设置单独一行带卡片）
 */
export function foldLayout(
  msgs: TaskMessage[],
  isOpen: (d: Dispatch) => boolean = () => false,
  prefs: DisplayPrefs = DEFAULT_DISPLAY_PREFS,
  card?: DisplayCtx['card'],
): FoldLayout {
  const open = new Set(
    dispatchesOf(msgs)
      .filter(isOpen)
      .map((d) => d.key),
  )
  const texts = msgs.flatMap((m, i) => (m.role === 'agent' && replyText(m).trim() ? [i] : []))
  if (!texts.length) return { flat: true, items: [], open }
  const lastText = texts[texts.length - 1]
  const ctx: DisplayCtx = { open, card }
  const visible = (p: DisplayPiece) => levelOf(p, prefs, ctx) !== 'process'
  const items: FoldItem[] = []
  let pending: Pending = { msgs: [], notes: 0, skip: new Set() }
  const flush = () => {
    if (pending.msgs.length) items.push({ kind: 'fold', ...brief(pending), show: true })
    pending = { msgs: [], notes: 0, skip: new Set() }
  }
  const grants = grantNotes(msgs)
  msgs.forEach((m, i) => {
    // 合并进前面那一行、或挂到工具卡片上的自动放行记录不单独显示，也不该把相邻的过程切成一行一行
    // （用户 2026-12-05 截图：每次自动允许执行 Lua 都切出一行「其他操作 1 次 · 思考 1 次」）
    if (m.role === 'system' && m.grant && grants.hidden.has(m.id)) return
    if (m.role !== 'agent' || keptOut(m)) {
      const p: DisplayPiece = { kind: 'note', msg: m }
      if (!visible(p)) return void pending.msgs.push(m)
      flush()
      items.push({
        kind: 'kept',
        msg: m,
        note: keptOut(m),
        spawned: !!m.spawned?.length && open.has(dispatchKey(m.id, -1)),
        tools: [],
      })
      return
    }
    const text = replyText(m).trim()
    const textShown = !!text && visible({ kind: 'text', msg: m, text, last: i === lastText })
    const procShown = hasProc(m) && visible({ kind: 'proc', msg: m })
    // 过程折起来时，单独要留在外面的调用（没办完的派单、单独一行的失败、插件登记的卡片）另起一项
    const loose = procShown
      ? []
      : m.tools.flatMap((x, k) => (visible({ kind: 'tool', msg: m, tool: x, index: k }) ? [k] : []))
    const procFold = hasProc(m) && !procShown
    const textFold = !!text && !textShown
    if (procFold) {
      pending.msgs.push(slice(m, { text: textFold, proc: true }))
      for (const k of loose) pending.skip.add(dispatchKey(m.id, k))
      if (textFold) pending.notes++
    }
    if (loose.length) {
      flush()
      items.push({ kind: 'kept', msg: m, note: false, spawned: false, tools: loose })
    }
    if (procShown || textShown) {
      flush()
      items.push({ kind: 'agent', msg: slice(m, { text: textShown, proc: procShown }) })
    }
    // 过程显示、这段话是短说明时：话在过程后面，收进下一行折叠条
    if (textFold && !procFold) {
      pending.msgs.push(slice(m, { text: true, proc: false }))
      pending.notes++
    }
  })
  flush()
  // 只有收尾动作（交建议、合回、记计划）的一行不出：第一行折叠条（名字下面那行）总是出
  let first = true
  for (const it of items) {
    if (it.kind !== 'fold') continue
    it.show = it.parts.length > 0 && (first || busy(it.msgs))
    first = false
  }
  return { flat: false, items, open }
}

/** 一行折叠条上写什么：工具（不含留在外面的）、派出几个子任务、面板推回几条结果、几段说明 */
function brief(p: Pending) {
  const others = p.msgs.filter((m) => m.role !== 'agent' && m.panel !== 'child' && m.panel !== 'wrapup')
  const helpers = others.reduce((n, m) => n + (m.spawned?.length ?? 0), 0)
  const b = processBrief(
    p.msgs.filter((m) => m.role === 'agent'),
    helpers,
    p.notes,
    p.skip,
  )
  // 面板推回的结果（后台命令、合并编译、子任务交回、提醒）也收在里面，按条数写
  const results = others.filter((m) => m.panel).length
  if (results) b.parts.push(t('{n} 条面板结果', { n: results }))
  return { msgs: p.msgs, ...b }
}

/** 这一行里有没有收尾动作以外的东西：说明、失败、面板消息、非收尾的调用 */
const busy = (list: TaskMessage[]) =>
  list.some((m) =>
    m.role === 'agent' ? !!m.text.trim() || m.tools.some((x) => toolRole(x) !== 'wrap' || !!x.failed) : true,
  )

/**
 * 这一段收尾后留在折叠外面的回复文字，朗读只念这些：折叠起来的思考、工具调用和短说明不念。
 * 还没有带正文的回复时是空串
 */
export function unfoldedText(msgs: TaskMessage[], prefs?: DisplayPrefs) {
  const { flat, items } = foldLayout(msgs, undefined, prefs)
  if (flat) return ''
  return items
    .flatMap((x) => (x.kind === 'agent' ? [replyText(x.msg).trim()] : []))
    .filter(Boolean)
    .join('\n\n')
}

/** 不变量（ADR 0090）：必显的话一定不在折叠里。测试和开发版都查，返回违反的消息 id */
export function pinnedInFolds(items: FoldItem[], isPinnedText: (m: TaskMessage) => boolean) {
  return items
    .flatMap((x) => (x.kind === 'fold' ? x.msgs.filter((m) => m.text.trim() && isPinnedText(m)) : []))
    .map((m) => m.id)
}
