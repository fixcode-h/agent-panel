/**
 * 账上的每一种写法怎么写进原文、怎么撤、现在还是不是面板写的那份（链接在 ./link.ts）。
 * 纯函数：给原文、回新原文，文件由调用的一方读写——服务端是 ../pointers/apply.ts，清理脚本是 ../unmount-cli.ts
 */
import { createHash } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { applyMountBlock, cutMountBlock, findMountBlock, type MountStyle } from '../../../shared/mounts/block.ts'
import type { MountWrite } from '../../../shared/mounts/ledger.ts'
import {
  addJsonItem,
  covers,
  dropJsonItem,
  dropJsonKey,
  jsonAt,
  jsonBare,
  jsonEmpty,
  parseJson,
  setJsonKey,
  type JsonTrace,
} from './json.ts'
import { appendTomlTable, parseTomlText, removeTomlTable, replaceTomlTable, tomlAt, tomlTableState } from './toml.ts'
import {
  appendTomlItem,
  dropTomlTrust,
  removeTomlItem,
  replaceTomlItem,
  tomlItemState,
  type TomlTrust,
} from './toml-items.ts'

export type TextWrite = Exclude<MountWrite, { kind: 'link' }>
export type LinkWrite = Extract<MountWrite, { kind: 'link' }>
export type WriteState = 'ok' | 'missing' | 'changed'

/** 要写的一处：账里那些「怎么撤」的记录写的时候才知道，这里没有 */
export type TextWant =
  | { kind: 'doc'; file: string; block: string; style: MountStyle }
  | { kind: 'json-key' | 'json-item'; file: string; path: string[]; value: unknown }
  | { kind: 'toml-table'; file: string; table: string; text: string }
  | { kind: 'toml-items'; file: string; table: string; text: string; trust?: TomlTrust }
export type LinkWant = { kind: 'link'; file: string; target: string }
export type Want = TextWant | LinkWant

/** 同一处：文件和位置一样就是同一处，内容变了算换，不算多出来一处 */
export function placeOf(w: Want | MountWrite): string {
  const at =
    w.kind === 'json-key'
      ? w.path
      : w.kind === 'json-item'
        ? [...w.path, JSON.stringify(w.value)]
        : w.kind === 'toml-table' || w.kind === 'toml-items'
          ? [w.table]
          : []
  return JSON.stringify([w.kind, w.file, ...at])
}

/** 换行不算内容：编辑器把整份换成 CRLF 不当成手改过 */
export const blockHash = (block: string) => createHash('sha256').update(block.replaceAll('\r\n', '\n')).digest('hex')

/** 读得通吗；读不通抛 FileError */
export function checkText(kind: TextWrite['kind'], text: string): void {
  if (kind === 'toml-table' || kind === 'toml-items') parseTomlText(text)
  else if (kind !== 'doc') parseJson(text)
}

/** 撤完以后什么都不剩（文件是面板新建的就删掉） */
export const nothingLeft = (kind: TextWrite['kind'], text: string) =>
  kind === 'json-key' || kind === 'json-item' ? jsonEmpty(text) : !text.replace(/^\ufeff/, '').trim()

export function writeState(text: string, w: TextWrite): WriteState {
  switch (w.kind) {
    case 'doc': {
      const now = findMountBlock(text)
      return now === undefined ? 'missing' : blockHash(now) === w.hash ? 'ok' : 'changed'
    }
    case 'json-key': {
      const now = jsonAt(text, w.path)
      return now === undefined ? 'missing' : covers(now, w.value) ? 'ok' : 'changed'
    }
    case 'json-item': {
      const now = jsonAt(text, w.path)
      return Array.isArray(now) && now.some((x) => isDeepStrictEqual(x, w.value)) ? 'ok' : 'missing'
    }
    case 'toml-table':
      return tomlTableState(text, w)
    case 'toml-items':
      return tomlItemState(text, w)
  }
}

/**
 * 几处写在同一个上级里时，上级是谁新建的、原来空不空要合在一起记：先撤哪个都行，撤到最后一个时才收拾上级。
 * 只留还在用的和这一处有关的，账不会越记越长
 */
export function traceOf(writes: readonly MountWrite[]): JsonTrace {
  const out: JsonTrace = { made: [], blank: [] }
  for (const w of writes) if (w.kind === 'json-key' || w.kind === 'json-item') addTrace(out, w)
  return out
}
export function addTrace(to: JsonTrace, more: JsonTrace) {
  for (const p of more.made) if (!to.made.some((x) => isDeepStrictEqual(x, p))) to.made.push(p)
  for (const b of more.blank) if (!to.blank.some((x) => isDeepStrictEqual(x.path, b.path))) to.blank.push(b)
}
const above = (p: string[], path: string[]) => p.length <= path.length && p.every((k, i) => k === path[i])
export function pickTrace(trace: JsonTrace, path: string[]): JsonTrace {
  return { made: trace.made.filter((p) => above(p, path)), blank: trace.blank.filter((b) => above(b.path, path)) }
}

/**
 * 撤掉一处；撤不干净（TOML 被改写成拆不出来的样子）返回 undefined。已经不在的只收拾空了的上级。
 * rest 是同一个文件里还留着的别的几处：撤 TOML 的一段时会改它们记的空行数，调用方传自己的副本
 */
export function dropWrite(
  text: string,
  w: TextWrite,
  trace: JsonTrace = traceOf([w]),
  rest: readonly TextWrite[] = [],
): string | undefined {
  // MCP 条目和钩子写在同一个文件里、一段挨着一段：撤掉哪一段，空行都交给紧跟着的那一段，不分种类
  const near = rest.filter((x) => x.kind === 'toml-table' || x.kind === 'toml-items')
  switch (w.kind) {
    case 'doc':
      return cutMountBlock(text, w.pad)
    case 'json-key':
      return dropJsonKey(text, w.path, trace)
    case 'json-item':
      return dropJsonItem(text, w.path, w.value, trace)
    case 'toml-table':
      return removeTomlTable(text, w, near)
    case 'toml-items':
      return removeTomlItem(text, w, near)
  }
}

/**
 * 这几处要撤、要换内容：先把用户点信任时 CLI 记下的删掉（ADR 0115）。要在撤第一处之前调：
 * 序号按现在的位置算，而且删完文件才和刚写上去时一样，后面撤的空行才对得上
 */
export const dropTrust = (text: string, going: readonly TextWrite[]) => {
  const items = going.filter((w) => w.kind === 'toml-items')
  return items.length ? dropTomlTrust(text, items) : text
}

/**
 * 照账撤掉一个文件里的几处。用户改过的（没 force）、拆不出来的留着；
 * 撤完什么都不剩、文件又是面板新建的（created）时 text 为 undefined：该删掉它
 */
export function undoText(
  was: string,
  mine: readonly TextWrite[],
  o: { force: boolean; created: boolean; trace?: JsonTrace },
) {
  // 用副本撤：TOML 表会改留下来那几张记的空行数，调用方没写成要重来时得从原来的账算起
  const copies = structuredClone(mine) as TextWrite[]
  const trace = o.trace ?? traceOf(copies)
  const left: TextWrite[] = []
  const rest = new Set(copies)
  const stays = (at: string, w: TextWrite) => !o.force && writeState(at, w) === 'changed'
  let text = dropTrust(
    was,
    copies.filter((w) => !stays(was, w)),
  )
  for (const w of copies) {
    rest.delete(w)
    const keep = stays(text, w)
    const next = keep ? undefined : dropWrite(text, w, trace, [...rest])
    if (next === undefined) left.push(w)
    else text = next
  }
  return { text: o.created && nothingLeft(mine[0].kind, text) ? undefined : text, left }
}

/** 撤掉 CLI 自己跟着登记记下来的一处；文件是跟着登记才有的、又只剩空壳时返回 undefined */
export function undoEcho(was: string, path: string[], created: boolean): string | undefined {
  const next = dropJsonKey(was, path, { made: [], blank: [] })
  return created && jsonBare(next) ? undefined : next
}

/** 值里有没有哪一处写着这几个目录之一（登记的市场是不是我们的） */
export function mentions(v: unknown, dirs: readonly string[]): boolean {
  if (typeof v === 'string') return dirs.includes(v.replaceAll('\\', '/').replace(/\/+$/, ''))
  return !!v && typeof v === 'object' && Object.values(v).some((x) => mentions(x, dirs))
}

/**
 * 写上一处，或把已有的换成新的（能不能换由调用方先判断）；old 是账上原来那一笔。
 * 返回要记的账；数组里用户自己已经写了一样的、不用面板再写时没有账
 */
export function putWrite(text: string, want: TextWant, old: MountWrite | undefined, trace: JsonTrace) {
  switch (want.kind) {
    case 'doc': {
      const r = applyMountBlock(text, want.block)
      const pad = r.pad ?? (old?.kind === 'doc' ? old.pad : undefined)
      const write: MountWrite = {
        kind: 'doc',
        file: want.file,
        hash: blockHash(want.block),
        style: want.style,
        ...(pad !== undefined && { pad }),
      }
      return { text: findMountBlock(text) && writeState(text, write as TextWrite) === 'ok' ? text : r.text, write }
    }
    case 'json-key':
    case 'json-item': {
      const { kind, file, path, value } = want
      const same = kind === 'json-key' && covers(jsonAt(text, path), value)
      const r =
        kind === 'json-item'
          ? addJsonItem(text, path, value)
          : { added: true, ...(same ? { text, made: [], blank: [] } : setJsonKey(text, path, value)) }
      if (!r.added && !old) return { text, write: undefined }
      addTrace(trace, r)
      return { text: r.text, write: { kind, file, path, value, ...pickTrace(trace, path) } as MountWrite }
    }
    case 'toml-table': {
      const { kind, file, table } = want
      const w: TextWrite = old?.kind === 'toml-table' ? old : { kind, file, table, text: want.text, pad: 1 }
      const state = tomlTableState(text, w)
      // 和要写的一样：排版被 CLI 重排过也不去动它
      if (state !== 'missing' && tomlTableState(text, { ...w, text: want.text }) === 'ok')
        return { text, write: { ...w, text: state === 'ok' ? w.text : want.text } as MountWrite }
      if (state === 'missing') {
        const r = appendTomlTable(text, table, want.text)
        return { text: r.text, write: { kind, file, ...r.write } as MountWrite }
      }
      const r = replaceTomlTable(text, w, want.text)
      // 拆不出来换不了：当成没写成，让上面报出来
      if (!r) return undefined
      return { text: r.text, write: { ...w, text: r.body } as MountWrite }
    }
    case 'toml-items': {
      const { kind, file, table } = want
      const had = old?.kind === 'toml-items' ? old : undefined
      const w = had ?? { ...want, pad: 1 }
      const trust = (own?: boolean) => want.trust && { trust: { ...want.trust, ...(own && { had: true }) } }
      const kept = trust(had?.trust?.had)
      const state = tomlItemState(text, w)
      if (state !== 'missing' && tomlItemState(text, { ...w, text: want.text }) === 'ok')
        return { text, write: { ...w, text: state === 'ok' ? w.text : want.text, ...kept } as MountWrite }
      if (state === 'missing') {
        const r = appendTomlItem(text, table, want.text)
        // 用户自己的钩子已经有信任记录的，以后撤空了也留着那张表
        const own = !!want.trust && tomlAt(text, want.trust.table) !== undefined
        return { text: r.text, write: { kind, file, ...r.write, ...trust(own) } as MountWrite }
      }
      const r = replaceTomlItem(text, w, want.text)
      if (!r) return undefined
      return { text: r.text, write: { ...w, text: r.body, ...kept } as MountWrite }
    }
  }
}
