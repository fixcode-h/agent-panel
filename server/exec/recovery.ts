import type { TaskMessage } from '../../shared/schema.ts'
import { t } from '../../shared/i18n.ts'
import { clip } from '../../shared/text.ts'
import { getCli } from '../../shared/clis.ts'

// 面板自己换做法重跑（丢会话重开、去掉思考强度、断流续接）时写进对话的说明和收口。
// 从 runner.ts 拆出来：纯文字和判断，不碰进程和会话，单测直接测

/**
 * 续接不到原来的会话：Claude Code「No conversation found with session ID」、Pi「No session found matching」、
 * Command Code「No session "x" found to resume」「Session not found」、Codex「no rollout found for thread id」
 * 及 codex.ts 包装的「（thread not found）」。只认「no 会话 … found」「会话 … not found」：宽写法会把
 * cannot / Unknown / Rust 的 thread 'main' panicked 之类误判成会话没了——丢会话重开后算重试过，
 * 断流续接、环境性重试、上下文降级这些自救都不再走
 */
export const SESSION_NOT_FOUND =
  /\bno (?:session|conversation|thread)s?\b[^\n]{0,60}\bfound\b|\b(?:session|conversation|thread)\b(?!\s+'[^'\n]*'\s+panicked)[^\n]{0,40}\bnot found\b|\bno rollout found\b/i

/** 说明后面附上 CLI 的原始报错：面板的判断是按报错文字猜的，猜错了用户要能看出真正出了什么事 */
const withRaw = (text: string, detail: string) => [text, t('原始输出：'), clip(detail.trim(), 300)].join('\n')

/**
 * 丢掉会话重开那一行：前半句是原因，后半句按对话 / 节点、有没有带上之前的对话说明怎么接着做。
 * 写的是已经做了的事，重跑成败都成立，不用收口
 */
export function restartNoteText(why: string, o: { chat: boolean; carried: boolean; detail: string }) {
  const text = !o.chat
    ? t('{why}。已丢掉旧会话、开新会话用完整提示重新执行这一步。', { why })
    : o.carried
      ? t('{why}。已丢掉旧会话、开新会话重新执行这一轮，之前的对话按长度裁剪后一起带上了。', { why })
      : t('{why}。已丢掉旧会话、开新会话重新执行这一轮。', { why })
  return withRaw(text, o.detail)
}

/** CLI 说这个模型不能调思考强度、面板去掉强度重跑那一行 */
export const noEffortRetryText = (model: string, effort: string, detail: string) =>
  withRaw(
    t('模型 {model} 不支持设置思考强度（{effort}），已去掉思考强度重新执行；面板重启前这个模型都不再传思考强度。', {
      model,
      effort,
    }),
    detail,
  )

/**
 * 已经在哪些对话里说过「这个模型的思考强度不传了」（对话 id + CLI + 模型）：markNoEffort 记在进程里、
 * 对所有对话生效，每个对话第一次碰到时说一次。返回 true 表示这次该说（同时记下，之后不再重复）
 */
const noEffortTold = new Set<string>() // 模块状态：运行时，「说过一次」的记录，重启后最多再提醒一次
export function firstNoEffortTell(key: string) {
  if (noEffortTold.has(key)) return false
  noEffortTold.add(key)
  return true
}

/** 之前被拒过、这一轮没传思考强度那一行：不说的话用户在下拉里选的强度悄悄失效 */
export const noEffortSkippedText = (model: string, effort: string) =>
  t('模型 {model} 之前报过不支持设置思考强度，这一轮没有传思考强度（{effort}）；面板重启前这个模型都不再传。', {
    model,
    effort,
  })

/** 对话换了 CLI 那一行：旧会话是另一个 CLI 的，接不上，新会话带上之前的对话。不说的话看起来像悄悄换了人 */
export const cliSwitchedText = (from: string, to: string) =>
  t('已从 {from} 换成 {to}，之前的会话不再续用，之前的对话会带给新会话。', {
    from: getCli(from)?.name ?? from,
    to: getCli(to)?.name ?? to,
  })

/**
 * 换了模型、但前后走的不是同一个接口：旧会话接不上，新会话只带得过去文字。不说的话用户以为模型还记得之前读过的文件。
 * from / to 是两边接口的名字；旧记录没记走的哪个接口时 from 是 undefined
 */
export const apiSwitchedText = (cli: string, from: string | undefined, to: string) =>
  from === undefined
    ? t(
        '换了模型。这段对话是旧版面板记的，不知道之前走的哪个接口，旧会话不再续用：开了新会话，之前的对话按文字带过去，读过的文件、命令输出要用时会重新看。',
      )
    : t(
        '换模型时接口也换了（{from} → {to}），{cli} 的旧会话接不上：开了新会话，之前的对话按文字带过去，读过的文件、命令输出要用时会重新看。',
        { cli, from, to },
      )

/**
 * 对话里用户换了模型、供应商或思考强度那一行（同一个 CLI；换 CLI 的是 cliSwitchedText）：从下一轮回复开始用新的。
 * 都没变、或者换了 CLI 时返回空字符串。name 给出模型怎么写（带上供应商：同名模型换了一家也看得出）
 */
export function runSwitchedText<R extends { cli: string; api?: string; model: string; effort: string }>(
  from: R,
  to: R,
  name: (r: R) => string = (r) => r.model,
): string {
  if (from.cli !== to.cli) return ''
  const parts = [
    (from.model !== to.model || from.api !== to.api) &&
      t('模型换成 {to}（原来 {from}）', { to: name(to) || t('默认模型'), from: name(from) || t('默认模型') }),
    from.effort !== to.effort &&
      t('思考强度换成 {to}（原来 {from}）', { to: to.effort || t('默认'), from: from.effort || t('默认') }),
  ].filter(Boolean)
  return parts.length ? t('{what}，从下一轮回复开始生效。', { what: parts.join(t('，')) }) : ''
}

/** 面板写进对话的一行说明（不设 transient：继续执行时不能当状态说明弹掉） */
export const systemNote = (id: string, agentId: string, step: string, text: string): TaskMessage => ({
  id,
  role: 'system',
  agentId,
  step,
  text,
  tools: [],
  at: new Date().toISOString(),
})

/** 自动续接前写进对话的报错：续接成功后要收回成普通说明 */
export interface NetNote {
  msg: TaskMessage
  base: string
  n: number
}

/**
 * 续接成功了：之前那次断开的报错已经不成立，收成普通说明。
 * 不收的话对话里会一直挂着一张红色的「执行失败」卡片，用户以为这一轮失败了。
 * restarted：续接时原会话没了、换新会话重新执行，不能说「从中断的地方继续了」，新会话是从头做的
 */
export function settleNetNotes(notes: NetNote[], restarted = false) {
  for (const { msg, base, n } of notes) {
    msg.error = undefined
    msg.transient = true
    const done = restarted
      ? t('连接中断后续接不上原来的会话，已开新会话重新执行。')
      : t('已自动续接会话（第 {n} 次），从中断的地方继续了。', { n })
    msg.text = [base, '', done].join('\n')
    const resolved = restarted ? t('续接不上，已开新会话重新执行') : t('已自动续接，从中断的地方继续了')
    if (msg.alert) msg.alert = { ...msg.alert, level: 'warn', resolved }
  }
}

/** 上下文超长、丢掉旧会话换成裁剪后的新会话时写进对话的提示：接上了要收回成普通说明 */
export interface ContextNote {
  msg: TaskMessage
  base: string
  /** 压缩抖动后在原会话里续了一轮（不是丢会话裁剪重开）：收口的说明不一样，也用它判断「只续一次」 */
  thrash?: boolean
}

/**
 * 裁剪后的新会话接上了：那张「执行失败」卡片要收成普通说明。
 * 不收的话后面每一轮都看着像失败了，而这轮其实已经继续做下去了。
 */
export function settleContextNotes(notes: ContextNote[]) {
  for (const { msg, base, thrash } of notes) {
    msg.error = undefined
    msg.transient = true
    msg.text = [
      base,
      '',
      thrash
        ? t('已在原会话里续了一轮，让模型分段读取，这一轮继续做完了。')
        : t('已丢掉旧会话，把对话裁剪后开新会话接着做了。'),
    ].join('\n')
    if (msg.alert)
      msg.alert = {
        ...msg.alert,
        level: 'warn',
        resolved: thrash ? t('续了一轮，继续做完了') : t('已裁剪对话，新会话接上了'),
      }
  }
}

/**
 * 重试成功了：把本轮那张（或几张）「正在重试」收成已恢复（界面上变灰，不用再处理）。
 * from 是本轮在 messages 里的起点（runAgent 进来时的长度）：轮次由索引定，不按「最后一条用户消息」猜——
 * 执行中用户插话会往同一轮里再 push 一条 user，按 role 找边界会把它误当成新的一轮，卡就永远收不掉。
 * 返回是否真收到了一张：没有就不再多插一行「重试成功」。
 */
export function settleRetryNotes(messages: TaskMessage[], note: string, from = 0): boolean {
  let settled = false
  for (let i = messages.length - 1; i >= from; i--) {
    const tools = messages[i].tools
    for (let j = tools.length - 1; j >= 0; j--) {
      const alert = tools[j].alert
      if (alert?.kind !== 'retry' || alert.resolved) continue
      tools[j] = { ...tools[j], alert: { ...alert, resolved: note } }
      settled = true
    }
  }
  return settled
}

/**
 * 重试用完、没有恢复：把本轮还挂着的「正在重试」撤掉，失败原因由紧跟着的那行「自动重试 N 次后仍然失败」交代。
 * 不能收成 resolved：resolved 在界面上就是「已恢复」（灰掉、打勾），和「重试用完了」自相矛盾（用户 2026-11-17 报）。
 * from 的含义同 settleRetryNotes。
 */
export function dropRetryNotes(messages: TaskMessage[], from = 0) {
  for (let i = messages.length - 1; i >= from; i--) {
    const m = messages[i]
    if (m.tools.some((x) => x.alert?.kind === 'retry' && !x.alert.resolved))
      m.tools = m.tools.filter((x) => x.alert?.kind !== 'retry' || !!x.alert.resolved)
  }
}
