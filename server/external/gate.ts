/**
 * 一次调用过不过「外面能做什么」那张表（ADR 0114）：开头按参数算出的权限行问一次，执行中工具自己要确认的再对一次。
 * 一次调用建一个，问过哪几行记在这里、不记在会话上：两个调用同时跑时不能互相借
 */
import { strictest } from '../../shared/external/perms.ts'
import type { PermLevel } from '../../shared/mounts/meta.ts'
import type { Elicit, JobRun } from '../plugins/mcp-endpoint/job-box.ts'
import type { McpCallContext, PluginConfirm, PluginConfirmResult } from '../plugins/sdk.ts'
import { ASK_WAIT_MS, askText, deniedText, outcomeOf, plain, refusalText } from './ask.ts'
import { levelOf, permLabel } from './perms.ts'

export interface GateInput {
  /** 这次调用归哪几行（全名）；空的按先问 */
  perms: readonly string[]
  /** 工具归谁：插件 id 或 panel。工具里写的行不带前缀，拼全名用它 */
  owner: string
  /** 弹窗里「要做什么」 */
  what: string
  cliName: string
  /** 这次调用的弹窗，已经排好队（./ask.ts 的 popupOf） */
  popup: Elicit
  project?: string
  /** 每一行现在是哪一档、叫什么；单测换成假的 */
  level?: (fullId: string) => PermLevel
  label?: (fullId: string) => string
}

export interface Gate {
  /** 开头问，用这次调用的弹窗 */
  before: () => Promise<{ ok: true } | { ok: false; text: string }>
  /** 交给工具的 ctx.confirm：走任务箱的 run.ask，没人在等时挂着等 Agent 来取结果 */
  confirm: (ask: JobRun['ask']) => NonNullable<McpCallContext['confirm']>
}

const isWord = (c: string | undefined) => !!c && /[\p{L}\p{N}_]/u.test(c)

/** 开头那次窗口里已经写着这条命令：前后不能还连着字，宏叫 quit_test 时里面那步 quit 不算给用户看过 */
function shows(shown: string, command: string): boolean {
  for (let i = shown.indexOf(command); i >= 0; i = shown.indexOf(command, i + 1)) {
    const cut = isWord(command[0]) && isWord(shown[i - 1])
    const goesOn = isWord(command.at(-1)) && isWord(shown[i + command.length])
    if (!cut && !goesOn) return true
  }
  return false
}

/** 窗口里只有这一段文字：标题后面接正文，超长的从正文后面截 */
const confirmWhat = (req: PluginConfirm) => plain([req.title, req.detail].filter((x) => x?.trim()).join('\n'))

export function openGate(i: GateInput): Gate {
  const level = i.level ?? levelOf
  const label = i.label ?? permLabel
  const what = plain(i.what)
  /** 这次调用里问过、用户点了同意的行 */
  const asked = new Set<string>()
  /** 开头那次弹给用户看、他点了同意的文字 */
  let shown = ''
  const project = i.project && { project: plain(i.project) }
  /** 正开着、还没点的那次：同一件事同时要确认几次（批量里每项问一次），只弹一个窗口 */
  const pending = new Map<string, Promise<PluginConfirmResult>>()

  /** 这几行都改成直接做就不会再问；有一行清单里没有（插件写错了）时改不了，不去叫用户改 */
  const rowsToOpen = (rows: readonly string[]) =>
    rows.length && rows.every((p) => label(p) !== p) ? rows.map(label).join('」「') : undefined

  async function before(): ReturnType<Gate['before']> {
    const levels = i.perms.map(level)
    const worst = strictest(levels)
    if (worst === 'deny') return { ok: false, text: deniedText(label(i.perms[levels.indexOf('deny')]!)) }
    if (worst === 'allow') return { ok: true }
    const row = rowsToOpen(i.perms.filter((_, n) => levels[n] === 'ask'))
    const message = askText({ what, ...project, canAllow: !!row })
    const got = outcomeOf(await i.popup(message, { timeoutMs: ASK_WAIT_MS }))
    if (got !== 'yes') return { ok: false, text: refusalText(got, { what, cliName: i.cliName, row }) }
    for (const p of i.perms) asked.add(p)
    shown = what
    return { ok: true }
  }

  /** 弹窗问这一次；同意了记下来 */
  async function askNow(ask: JobRun['ask'], req: PluginConfirm, row: string | undefined): Promise<PluginConfirmResult> {
    const text = confirmWhat(req)
    const open = row && !req.must ? rowsToOpen([row]) : undefined
    const got = outcomeOf(await ask(askText({ what: text, ...project, canAllow: !!open }), ASK_WAIT_MS))
    if (got !== 'yes')
      return { allow: false, message: refusalText(got, { what: plain(req.title), cliName: i.cliName, row: open }) }
    if (row) asked.add(row)
    return { allow: true, message: '' }
  }

  async function confirm(ask: JobRun['ask'], req: PluginConfirm): Promise<PluginConfirmResult> {
    const row = req.perm ? `${i.owner}.${req.perm}` : undefined
    const now = row && level(row)
    // 先看「不许」：执行到一半用户在面板里改成了不许，开头问过的也不算
    if (row && now === 'deny') return { allow: false, message: deniedText(label(row)) }
    if (row && (asked.has(row) || (now === 'allow' && !req.must))) return { allow: true, message: '' }
    // 开头的窗口里已经写着要跑的这条命令：同一件事不弹两遍。只认插件写明的 command，不拿正文去比：
    // 「要删的资源里有你手动改的，删了找不回来」正文第一行是资源路径，开头那次也写着它，比上了用户就没机会知道
    const command = plain(req.command ?? '', Infinity)
    if (!row && command && shows(shown, command)) return { allow: true, message: '' }
    const key = row ?? `${req.title}\n${req.detail ?? ''}`
    const same = pending.get(key) ?? askNow(ask, req, row).finally(() => pending.delete(key))
    pending.set(key, same)
    return same
  }

  return { before, confirm: (ask) => (req) => confirm(ask, req) }
}
