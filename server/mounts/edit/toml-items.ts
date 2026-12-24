/**
 * 按原文改 TOML 里的数组表：自动保护的钩子在 Codex 里是一组 [[hooks.PreToolUse]]（ADR 0115）。
 * 和 ./toml.ts 的单张表不同，同一个名字可以写好几组，用户自己的钩子和面板的排在一起，只能按内容认出哪一组是面板写的。
 *
 * 用户在 CLI 里点了信任以后，它自己在同一个文件里记一笔，键里带着这是第几组；撤的时候按现在的位置算出来一起删，
 * 不删的话，后面补上来的那一组会被当成「改过的」。全是纯函数，服务端和清理脚本用同一份
 */
import { isDeepStrictEqual } from 'node:util'
import { cutRange } from '../../../shared/mounts/cut.ts'
import { FileError } from './errors.ts'
import {
  addedNotes,
  cutSpans,
  lineAbove,
  markOf,
  parseTomlText,
  pick,
  read,
  stick,
  swapSpans,
  tablePath,
  tomlAt,
  under,
  withMark,
  type Span,
  type TomlWrite,
} from './toml.ts'

/** 信任记在哪，见 shared/mounts/ledger.ts 的 toml-items */
export interface TomlTrust {
  table: string
  keys: string[]
  had?: boolean
}
export interface TomlItemWrite extends TomlWrite {
  trust?: TomlTrust
}

/** 数组里的一组：从 [[名字]] 到下一组之前归它的全部语句（子表可能被隔开成几段） */
interface Item {
  /** 第几组，从 0 起 */
  at: number
  value: unknown
  spans: Span[]
}

function itemsOf(text: string, table: string): Item[] {
  const path = tablePath(table)
  const { root, list } = read(text)
  const values = pick(root, path) as unknown[]
  const out: Item[] = []
  list.forEach((s, i) => {
    if (s.kind === 'array' && isDeepStrictEqual(s.key, path)) {
      out.push({ at: out.length, value: values[out.length], spans: [{ from: s.from, to: s.to }] })
      return
    }
    const last = out.at(-1)?.spans
    if (!last || !under(s.header, path)) return
    if (last.at(-1)!.to >= list[i - 1].to) last.at(-1)!.to = s.to
    else last.push({ from: s.from, to: s.to })
  })
  return out
}

/** 一组里要跑的命令 */
export function commandsOf(value: unknown): string[] {
  const hooks = (value as { hooks?: unknown } | undefined)?.hooks
  return (Array.isArray(hooks) ? hooks : []).flatMap((h) => (typeof h?.command === 'string' ? [h.command] : []))
}

const mine = (w: TomlWrite) => (tomlAt(w.text, w.table) as unknown[])[0]

/** 面板写的那一组现在在哪。same：一个字没改；被改过的按命令、按上面那行说明认 */
function find(text: string, w: TomlWrite): (Item & { same: boolean }) | undefined {
  const items = itemsOf(text, w.table)
  const want = mine(w)
  const same = items.find((x) => isDeepStrictEqual(x.value, want))
  if (same) return { ...same, same: true }
  const mark = markOf(w.text)
  const commands = commandsOf(want)
  const near =
    items.find((x) => commandsOf(x.value).some((c) => commands.includes(c))) ??
    items.find((x) => mark && text.slice(lineAbove(text, x.spans[0].from), x.spans[0].from).trimEnd() === mark)
  return near && { ...near, same: false }
}

const spansOf = (text: string, w: TomlWrite, x: Item) =>
  withMark(
    text,
    x.spans.map((s) => ({ ...s })),
    markOf(w.text),
  )

/** 换了排版不算改过；多一个字段、多一行注释、整个数组改成写在等号后面都算 */
export function tomlItemState(text: string, w: TomlWrite): 'ok' | 'missing' | 'changed' {
  const own = find(text, w)
  if (own) return own.same && !addedNotes(text, spansOf(text, w, own), w.text) ? 'ok' : 'changed'
  const now = tomlAt(text, w.table)
  return Array.isArray(now) && now.some((v) => isDeepStrictEqual(v, mine(w))) ? 'changed' : 'missing'
}

/** 接在末尾一组。用户把钩子写成了行内的（hooks = {…}、PreToolUse = […]）时接不上去，抛错 */
export function appendTomlItem(text: string, table: string, block: string): { text: string; write: TomlWrite } {
  parseTomlText(text)
  const out = stick(text, table, block)
  try {
    parseTomlText(out.text)
  } catch {
    throw new FileError('inline', table)
  }
  return out
}

/** 删掉面板写的那一组；拆不出来的返回 undefined，已经不在的原样返回。rest 见 ./toml.ts 的 cutSpans */
export function removeTomlItem(text: string, w: TomlItemWrite, rest: readonly TomlWrite[] = []): string | undefined {
  const own = find(text, w)
  if (!own) return tomlItemState(text, w) === 'missing' ? text : undefined
  const spans = spansOf(text, w, own)
  // 原文没有结尾换行时补过两个。后面接着 CLI 记的信任（用户自己那几条）时，它写之前自己也会补一个，
  // 只拿掉空的一行，才和没挂载过、用户只信任了自己的钩子时一样（codex-cli 0.180.0 实测）
  const next = read(text).list.find((s) => s.from >= spans.at(-1)!.to)
  const state = w.trust && tablePath(w.trust.table)
  const pad = next && state && under(next.key, state) ? Math.min(w.pad, 1) : w.pad
  return cutSpans(text, spans, { ...w, pad }, rest)
}

/** 在原来的位置换成新的内容：换了位置的话，后面几组的序号跟着变，用户自己的也要重新信任 */
export function replaceTomlItem(text: string, w: TomlWrite, block: string) {
  const own = find(text, w)
  return own && swapSpans(text, spansOf(text, w, own), block)
}

/** 数组里命令符合 match 的每一组，原文连同上面那行说明一起给出来：账本丢了时靠它认 */
export function tomlItemsLike(text: string, table: string, mark: string, match: (command: string) => boolean) {
  return itemsOf(text, table)
    .filter((x) => commandsOf(x.value).some(match))
    .map((x) =>
      withMark(text, x.spans, mark)
        .map((s) => text.slice(s.from, s.to))
        .join(''),
    )
}

/** Windows 上 CLI 记的是反斜杠、可能带 \\?\ 前缀，盘符大小写也不一定；别的平台逐字比 */
function plainKey(key: string): string {
  const p = key.replaceAll('\\', '/').replace(/^\/\/\?\//, '')
  return /^[a-z]:\//i.test(p) ? p.toLowerCase() : key
}

/** 这一组在信任表里的键，一个钩子一行：没信任过的那一个为 undefined */
function trustKeys(text: string, w: TomlItemWrite): (string | undefined)[] {
  const own = w.trust && find(text, w)
  if (!own) return []
  const all = Object.keys((tomlAt(text, w.trust!.table) as object | undefined) ?? {})
  const hooks = (own.value as { hooks?: unknown }).hooks
  return (Array.isArray(hooks) ? hooks : []).map((_, i) => {
    const want = w.trust!.keys.map((k) =>
      plainKey(k.replaceAll('{group}', () => `${own.at}`).replaceAll('{hook}', () => `${i}`)),
    )
    return all.find((k) => want.includes(plainKey(k)))
  })
}

/**
 * 用户信任了没有；不用信任的、这一组不在的为 undefined。
 * 用户在 CLI 里专门关掉的（enabled = false）是他自己的决定，不算没信任：再叫他去点信任没有用
 */
export function tomlTrusted(text: string, w: TomlItemWrite): boolean | undefined {
  const keys = trustKeys(text, w)
  if (!keys.length) return undefined
  const all = tomlAt(text, w.trust!.table) as Record<string, { trusted_hash?: unknown; enabled?: unknown }>
  return keys.every((k) => k !== undefined && (!!all[k]?.trusted_hash || all[k]?.enabled === false))
}

/** 归 path 的每一条语句删掉，表头前面空的那一行一起。写成内联表拆不出来的不动：留一条没人认的记录没有害处 */
function cutPath(text: string, path: string[]): string {
  const ours = read(text).list.filter((s) => under(s.kind === 'kv' ? [...s.header, ...s.key] : s.key, path))
  return ours.reduceRight((t, s) => cutRange(t, s.from, s.to, s.kind === 'kv' ? 0 : 1), text)
}

/**
 * 删掉这几组的信任记录。要在动这几组之前、一次算齐：删掉前面一组，后面的序号就变了。
 * CLI 第一次记的时候会先写一行空的 [hooks.state]，里面空了又不是用户原来就有的，也一起删
 */
export function dropTomlTrust(text: string, ws: readonly TomlItemWrite[]): string {
  const gone = ws.flatMap((w) =>
    trustKeys(text, w).flatMap((k) => (k === undefined ? [] : [[...tablePath(w.trust!.table), k]])),
  )
  if (!gone.length) return text
  const out = gone.reduce(cutPath, text)
  const { trust } = ws.find((w) => w.trust)!
  const left = tomlAt(out, trust!.table)
  const empty = !!left && typeof left === 'object' && !Object.keys(left).length
  return empty && !ws.some((w) => w.trust?.had) ? cutPath(out, tablePath(trust!.table)) : out
}
