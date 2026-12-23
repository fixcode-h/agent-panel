/**
 * cherry-pick 是不是用户要的（用户 2026-10-31：执不执行由用户说了算，Agent 不能自己发起；2026-11-03：不要求按固定说法回复）。
 *
 * 以前只看用户最近三条消息里有没有几个固定说法，认不出就直接拒绝。用户 2026-12-23 报：第一次搬没成（目标工作区没认对），
 * 来回说了几句「我本地不是这个啊」「你帮我加下」之后再搬同一个 changelist 就被拒，「这个分支也搬运下」也不认，
 * 用户怎么说都过不去。现在三步：
 * 1. 最近几条消息里有这个意思——放行，并记下「这一批搬到这几个目标」是用户要求的；
 * 2. 这一批、这几个目标用户要求过（上次没搬成、换个办法再搬），后来也没说「先别搬」——放行，不用再说一遍；
 * 3. 都不是——弹授权卡让用户点（server/grants/cherry-pick.ts），不再直接拒绝。没有界面能弹时才拒绝。
 */
import type { Task } from '../../shared/schema.ts'
import type { CherryPickArgs, PickResult } from './cherry-pick-targets.ts'

/** 要搬的一批改动：ids 用来认「是不是同一批」（P4 是 cl:编号，Git 是各提交的完整哈希），what 是给人看的说明 */
export interface PickBatch {
  ids: string[]
  what: string
}

/** 弹授权卡问用户：同意返回 ok，info 是用户同意时补充的话；没同意时 info 说明原因 */
export type AskCherryPick = (info: { what: string; targets: string[] }) => Promise<{ ok: boolean; info: string }>

/** 面板执行一次 cherry_pick（server/cherry-pick.ts 的 cherryPickFor 做出来）；ask 由这一轮执行给 */
export type CherryPickRun = (input: CherryPickArgs, ask?: AskCherryPick) => Promise<PickResult>

/** 用户最近几条消息都算：用户说了「cherry-pick 过去」，Agent 问一句、用户补一句「只要 lua」时，补的那句不用再重复要求 */
const ASK_WINDOW = 3

/**
 * 要搬改动的说法。认不出现在只是多弹一张卡，所以从严：日常开发话里常见的「按钮挪到右边」「配置拿过来看看」
 * 「照搬旧代码」「搬箱子的动画」都不算；「提 / 拿」只认「过去」，「提到」「拿到」是别的意思
 */
const PICK_WORDS =
  /cherry[\s_-]?pick|\bcp\b|\bback-?port|(?<![照生])搬(运|一?下|过|到|去|来|进|吧|了吧|\s*(cl)?\s*#?\d{4,}|\s*([，。！!,.~]|$))|(可以|能|该|现在|直接|开始)(搬|合并?|同步)了|(合并|合|同步|挑|移植|弄|带|放)(到|过去|进)|(合并|同步|移植)过来|(提|拿)过去/

/** 「不让搬」里的动作 */
const MOVE = String.raw`(?:cherry[\s_-]?pick|cp\b|back-?port|(?<![照生])搬|合并|同步|移植|合[到过进了]|(?:挑|弄|带|放|提|拿)[到过进])`

/**
 * 否定词。前面带着这些字的不是否定：「分别搬到 1_0 和 1_1」「特别」「识别」；「能不能搬」「要不要搬」「搬不搬」是在问；
 * 「怎么不搬过去」「要不搬过去吧」是催着搬
 */
const NOT = String.raw`(?:(?<![分特区个级类识辨鉴差性派告送])别|(?<![能要用需可])不(?:要|用|必|需要|能|许|准|可以)|(?<![能要用搬合同还再]|怎么|为什么|为啥|干嘛)不|无需|[先暂](?:时)?不|[没谁]让你|[没谁]叫你|取消|停止|don'?t|do not)`

/** 否定词和动作之间能隔着的：语气词，加一段「把……」「往……」 */
const GAP = String.raw`(?:再|先|急着|着急|给我|帮我|现在|直接|自己|擅自|随便|继续|接着|一起|也|都|\s)*`
const REFUSE_WORDS = new RegExp(String.raw`${NOT}${GAP}(?:[把将往给向][^，。,！!？?；;\n]{1,30}?${GAP})?${MOVE}`, 'g')

/** 「等我看完再搬」「晚点再合过去」：现在先不搬。「编译过了再搬过去」是让 Agent 做完再搬，不算 */
const LATER_WORDS = new RegExp(
  String.raw`(?:等我|等会|等一?下|等等|待会|晚点|晚些|回头|改天|明天|稍后|过会|过一会)[^。！!？?；;\n]{0,30}?再[^，。,！!？?；;\n]{0,12}?${MOVE}`,
  'g',
)

/** 只说一部分内容不搬：「资源不用搬」「表格不要合并」「其他的不用搬」 */
const PART_WORDS =
  /资源|资产|表格|配置|蓝图|贴图|图片|特效|动画|音频|文档|测试|\blua|其[他它]|其余|剩下|别的|[这那哪几]\S{0,2}个?文件|\.[a-z]\w+/
const ONLY_PART = new RegExp(String.raw`只(?:要|搬|合并?|同步)\s*(?:${PART_WORDS.source})`)

const CUT = /[，。,！!？?；;\n]/
/** 一段文字所在的小句（标点之间的那一截） */
const clauseAt = (text: string, from: number, to: number) =>
  `${text.slice(0, from).split(CUT).at(-1)}${text.slice(from, to)}${text.slice(to).split(CUT, 1)[0]}`

/**
 * 一句话是要搬、不让搬，还是没提。同一句里去掉不让搬的那截还有要搬的说法，按要搬算（「搬过去，不用合并资源」）；
 * 只是缩小范围的（「只要 lua，资源不用搬」）不算表态，沿用前面那句；带「先」「暂」的是叫停，点了部分内容也算不让搬
 */
function stanceOf(text: string): 'yes' | 'no' | '' {
  let stopped = false
  const now = text.replace(LATER_WORDS, () => {
    stopped = true
    return ' '
  })
  const only = ONLY_PART.test(now)
  const rest = now.replace(REFUSE_WORDS, (hit: string, at: number) => {
    // 「先别搬」是从「别」开始认的，往前多看两个字
    if (
      /[先暂急]/.test(now.slice(Math.max(0, at - 2), at) + hit) ||
      !(only || PART_WORDS.test(clauseAt(now, at, at + hit.length)))
    )
      stopped = true
    return ' '
  })
  if (PICK_WORDS.test(rest)) return 'yes'
  return stopped ? 'no' : ''
}

/** 句子里点了目标的名字。前后还连着字母数字的不算：目标叫 main 时「MainMenu.lua」不是在说它 */
const namesOf = (targets: string[]) =>
  targets
    .map((x) => x.split(/[\\/]/).filter(Boolean).at(-1)?.toLowerCase() ?? '')
    .filter(Boolean)
    .map((name) => new RegExp(`(?<![a-z0-9])${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![a-z0-9_])`))

/**
 * 用户最后一次提到搬不搬的那句。只看用户自己发的：面板推的、父子对话之间传的都不算；recent 表示在最近几条里。
 * 只点了目标名字的也算要搬（「放 1_1 里」），但盖不过前面的「先别搬」：「1_1 里那个报错先看下」不是同意
 */
function lastWord(task: Pick<Task, 'messages'>, targets: string[]) {
  const names = namesOf(targets)
  const said = task.messages.filter((m) => m.role === 'user' && !m.panel && !m.peer && !m.child)
  let named: { yes: boolean; recent: boolean; message: Task['messages'][number] } | null = null
  for (let i = said.length - 1; i >= 0; i--) {
    const text = (said[i]!.text ?? '').toLowerCase()
    const stance = stanceOf(text)
    const here = { yes: stance !== 'no', recent: said.length - i <= ASK_WINDOW, message: said[i]! }
    if (stance) return here.yes && named ? named : here
    if (!named && names.some((name) => name.test(text))) named = here
  }
  return named
}

/** 用户最近几条消息里有没有要 cherry-pick 的意思，或者点了目标的名字 */
export function userAsked(task: Pick<Task, 'messages'>, target: string | string[]): boolean {
  const last = lastWord(task, [target].flat())
  return !!last?.yes && last.recent
}

/**
 * 每个对话里用户要求搬过的「目标 + 批次」。只放内存：面板重启后忘了，最多再弹一次卡。
 * 按目标分开记：用户只要求搬到 A 时，Agent 自己再搬到 B 仍然要问。
 * overruled 是用户说了「先别搬」、后来又在卡上点了同意的那句：那句不再管用
 */
const asked = new Map<string, { keys: Set<string>; overruled?: Task['messages'][number] }>() // 模块状态：会话，跟着进程或连接一起没

const keysOf = (targets: string[], batch: PickBatch) =>
  targets.flatMap((t) => batch.ids.map((id) => `${t.replace(/\\/g, '/').toLowerCase()}\n${id}`))

/** 用户要求过就放行，认不出时问用户 */
export async function askedOrAsk(
  task: Pick<Task, 'id' | 'messages'>,
  all: string[],
  targets: string[],
  batch: PickBatch,
  ask: AskCherryPick | undefined,
): Promise<{ ok: boolean; info: string }> {
  const keys = keysOf(targets, batch)
  const had = asked.get(task.id) ?? { keys: new Set<string>() }
  asked.set(task.id, had)
  const remember = () => {
    for (const k of keys) had.keys.add(k)
  }
  const last = lastWord(task, all)
  if (last?.yes && last.recent) {
    remember()
    return { ok: true, info: '' }
  }
  // 说了先别搬：以前要求过的都不算数了，要搬得重新点头
  if (last && !last.yes && last.message.id !== had.overruled?.id) had.keys.clear()
  if (keys.every((k) => had.keys.has(k))) return { ok: true, info: '' }
  if (!ask)
    return {
      ok: false,
      info: '用户最近没有要求 cherry-pick：这个工具只在用户要求把改动搬到目标时才能用，不能自己发起。需要的话问用户要不要搬过去（不用让用户按固定说法回复，用户说要搬就行）。',
    }
  const r = await ask({ what: batch.what, targets })
  if (r.ok) {
    remember()
    if (last && !last.yes) had.overruled = last.message
  }
  return r
}
