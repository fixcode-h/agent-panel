/**
 * 把一个 Agent 的配置改成要的样子，或照账撤掉（ADR 0113）。先把要动的文件整份读通、在内存里改好，再一起写；
 * 中间任何一步失败，已经写的全部退回。只动面板自己的键、表、块、链接，别的一个字不碰
 */
import { existsSync } from 'node:fs'
import path from 'node:path'
import { getCli, type CliDefinition } from '../../../shared/clis.ts'
import { t } from '../../../shared/i18n.ts'
import type { AgentMount, MountWrite } from '../../../shared/mounts/ledger.ts'
import { MOUNT_NAME } from '../../../shared/mounts/pointer-schema.ts'
import { outsideScope } from '../../cli/outside.ts'
import { log } from '../../log.ts'
import { FileError } from '../edit/errors.ts'
import { jsonAt } from '../edit/json.ts'
import { MOUNT_MARK } from '../edit/mark.ts'
import { readRaw } from '../edit/read.ts'
import { marketDir } from '../edit/strays.ts'
import {
  blockHash,
  checkText,
  dropTrust,
  dropWrite,
  mentions,
  nothingLeft,
  pickTrace,
  placeOf,
  putWrite,
  traceOf,
  undoEcho,
  undoText,
  writeState,
  type LinkWrite,
  type TextWant,
  type TextWrite,
  type Want,
} from '../edit/writes.ts'
import { Changes, dropEmptyDirs, StaleFile } from './files.ts'
import { checkLink, putLink, undoLink } from './links.ts'
import { panelEntry } from './mcp-entries.ts'
import { busyError, changedError, fileError, takenError } from './messages.ts'
import { echoesOf, straysOf, wantsOf } from './registry.ts'
import type { PointInput } from './types.ts'

export type PointResult = Pick<AgentMount, 'writes' | 'created'>

const isText = <T extends Want | MountWrite>(w: T): w is Exclude<T, { kind: 'link' }> => w.kind !== 'link'
const isLink = (w: MountWrite): w is LinkWrite => w.kind === 'link'
const uniq = (xs: string[]) => [...new Set(xs)]

/** 有挂法的 CLI 算「挂载」这一种外写；只有一段文字指路的算「全局说明」 */
const scopeOf = (def: CliDefinition) => (def.mount ? 'mount' : 'global-doc')

/** 写的那一刻发现文件刚被别的程序改过：按新内容重新算一遍。几次都这样就停下来说清楚 */
export async function settled<T>(run: (ch: Changes) => Promise<T>): Promise<T> {
  for (let i = 1; ; i++) {
    const ch = new Changes()
    try {
      return await run(ch)
    } catch (e) {
      await ch.rollback()
      if (!(e instanceof StaleFile)) throw e
      if (i >= 3) throw busyError(e.file)
    }
  }
}

/** 整份读出来并确认读得通；kind 决定按哪种格式读 */
async function load(file: string, kind: TextWrite['kind']): Promise<string | undefined> {
  try {
    const text = await readRaw(file)
    if (text !== undefined) checkText(kind, text)
    return text
  } catch (e) {
    throw fileError(file, e)
  }
}

/** 这一处能不能动：账上有的看改没改过；账上没有、文件里却已经有的，是面板的才接手 */
function guard(text: string, want: TextWant | undefined, old: TextWrite | undefined, force: boolean): void {
  if (old) {
    if (!force && writeState(text, old) === 'changed') throw changedError()
    if (writeState(text, old) !== 'missing') return
  }
  if (!want) return
  const state = writeState(text, probe(want))
  if (state === 'missing' || (state === 'ok' && want.kind !== 'toml-table')) return
  if (!panelOwned(text, want)) throw takenError(want.file, nameOf(want))
  if (!force && state !== 'ok') throw changedError()
}

/** 标记块、市场名、插件名别人不会用；钩子本来就是按命令和说明注释认出来的；MCP 条目的名字是起的，要看有没有面板的标记 */
function panelOwned(text: string, want: TextWant): boolean {
  if (want.kind === 'doc' || want.kind === 'toml-items') return true
  if (want.kind === 'json-key' && want.path.at(-1)!.split('@').includes(MOUNT_NAME)) return true
  return panelEntry(text, want)
}
const nameOf = (want: TextWant) => ('table' in want ? want.table : want.kind === 'doc' ? '' : want.path.at(-1)!)

/** 还没写过的一处按「要写的内容」去比对现状 */
function probe(want: TextWant): TextWrite {
  switch (want.kind) {
    case 'doc':
      return { kind: 'doc', file: want.file, hash: blockHash(want.block), style: want.style }
    case 'toml-table':
    case 'toml-items':
      return { ...want, pad: 1 }
    default:
      return { ...want, made: [], blank: [] }
  }
}

/** 账上的原文跟着文件的换行，要写的一律是 \n */
const plain = (w: TextWrite | TextWant) => ('text' in w ? w.text.replaceAll('\r\n', '\n').trimEnd() : '')
const sameBody = (w: TextWrite, want: TextWant) => plain(w) === plain(want)

/** 一个文件里要撤的、要写的一起算好；返回新内容和要记的账 */
function rewrite(text: string, old: TextWrite[], want: TextWant[], force: boolean) {
  const kept = new Map(want.map((w) => [placeOf(w), w]))
  const had = new Map(old.map((w) => [placeOf(w), w]))
  // 没有账、按标记找出来的钩子，同一个事件下可能有两组（两个数据目录都挂过）：只换其中一组，另一组撤掉
  const goes = (w: TextWrite) => !kept.has(placeOf(w)) || had.get(placeOf(w)) !== w
  for (const w of old) if (goes(w)) guard(text, undefined, w, force)
  for (const w of want) guard(text, w, had.get(placeOf(w)), force)
  const trace = traceOf(old)
  // 内容要换的那几组也算：命令变了，CLI 不再认以前的信任，留着会让面板以为已经信任了
  let out = dropTrust(
    text,
    old.filter((w) => goes(w) || !sameBody(w, kept.get(placeOf(w))!)),
  )
  const rest = new Set(old)
  for (const w of old) {
    if (!goes(w)) continue
    rest.delete(w)
    const next = dropWrite(out, w, trace, [...rest])
    if (next === undefined) throw new FileError('shape', 'table' in w ? w.table : '')
    out = next
  }
  const writes: MountWrite[] = []
  for (const w of want) {
    // 账上没有、文件里有面板写的一张表：当成自己写过的来换
    const mine = had.get(placeOf(w)) ?? (w.kind === 'toml-table' ? { ...w, text: MOUNT_MARK, pad: 1 } : undefined)
    const r = putWrite(out, w, mine, trace)
    if (!r) throw new FileError('shape', nameOf(w))
    out = r.text
    if (r.write) writes.push(r.write)
  }
  // 上级是谁建的、原来空不空，等这个文件全写完了才齐
  for (const w of writes)
    if (w.kind === 'json-key' || w.kind === 'json-item') Object.assign(w, pickTrace(trace, w.path))
  return { text: out, writes }
}

/** 撤完什么都不剩、又是面板新建的文件：删掉。用户自己的文件本来就是空的，留着 */
const orDrop = (kind: TextWrite['kind'], text: string, file: string, created: Set<string>) =>
  created.has(file) && nothingLeft(kind, text) ? undefined : text

/**
 * 照 prev（上次的账）改成现在要的样子。没有账、用户确认过接手（force）时，文件里带面板标记的那几处当成旧账：
 * 别的数据目录写的，或账本丢了。这次不要的一起撤掉，不然它的工具条目一直留着、带着已经作废的凭据，卸下时也没人认。
 *
 * commit 是记账：账没记成（盘满、数据目录不让写）也算没写成，配置退回原样——不然配置里多出几处账上没有的，
 * 页面当成别的数据目录写的，卸下也还原不回去
 */
export function applyWrites(
  a: PointInput,
  prev: AgentMount | undefined,
  force: boolean,
  commit?: (r: PointResult) => Promise<void>,
): Promise<PointResult> {
  return outsideScope(a.def.id, scopeOf(a.def), async () => {
    const old = prev?.writes.length || !force ? prev : { created: [], ...prev, writes: await straysOf(a.def) }
    return settled(async (ch) => {
      const r = await applyOnce(ch, a, old, force)
      await commit?.(r)
      return r
    })
  })
}

async function applyOnce(ch: Changes, a: PointInput, prev: PointResult | undefined, force: boolean) {
  const wants = wantsOf(a)
  // 用副本算：撤 TOML 表时会改留下来那几张记的空行数，没写成要重来时得从原来的账算起
  const old = structuredClone(prev?.writes ?? [])
  const before = new Set(prev?.created ?? [])
  const wantText = wants.filter(isText)
  const oldText = old.filter(isText)
  const oldLinks = new Map(old.filter(isLink).map((w) => [w.file, w]))
  const wantLinks = wants.filter((w) => w.kind === 'link')

  // 先全部读通、算好、问过能不能动，再写第一个字
  const files = []
  for (const file of uniq([...oldText, ...wantText].map((w) => w.file))) {
    const [o, w] = [oldText.filter((x) => x.file === file), wantText.filter((x) => x.file === file)]
    const kind = (w[0] ?? o[0]).kind
    const was = await load(file, kind)
    let r
    try {
      r = rewrite(was ?? '', o, w, force)
    } catch (e) {
      throw e instanceof FileError ? fileError(file, e) : e
    }
    // 没有这个文件、也没有要写的：不新建一个空文件
    const next = was === undefined && !w.length ? undefined : orDrop(kind, r.text, file, before)
    files.push({ file, was, next, writes: r.writes })
  }
  for (const w of wantLinks) await checkLink(w, oldLinks.get(w.file), force)
  const echoes = missingEchoes(a.def, before)

  const writes: MountWrite[] = []
  for (const f of files) {
    try {
      await ch.text(f.file, f.was, f.next)
    } catch (e) {
      throw e instanceof StaleFile ? e : fileError(f.file, e)
    }
    writes.push(...f.writes)
  }
  for (const [file, w] of oldLinks) if (!wantLinks.some((x) => x.file === file)) await undoLink(ch, w)
  for (const w of wantLinks)
    try {
      writes.push(await putLink(ch, w))
    } catch (e) {
      throw fileError(w.file, e)
    }
  // 挂载目录换了地方（数据目录挪了位置、接手别的数据目录写的）：CLI 自己还记着旧地址，下一次启动先按旧的找，
  // 那一个会话什么都读不到（Claude Code 2.1.358 实测）。清掉它记的，让它照新的登记重新记
  const dirs = marketDirs(wantText)
  const moved = marketDirs(oldText).filter((d) => !dirs.includes(d))
  if (moved.length) await dropEchoes(ch, a.def, moved, before)
  const order = wants.map(placeOf)
  writes.sort((x, y) => order.indexOf(placeOf(x)) - order.indexOf(placeOf(y)))
  const created = uniq([...before, ...ch.created, ...echoes])
  const gone = files.filter((f) => f.next === undefined).map((f) => f.file)
  return { writes, created: created.filter((f) => !gone.includes(f)) }
}

/** CLI 以后会自己新建的那几个文件，现在还没有的先记下：它们只因为面板的登记才有，撤空了要一起删 */
function missingEchoes(def: CliDefinition, known: Set<string>): string[] {
  const files = echoesOf(def)
    .flat()
    .map((e) => e.file)
  return uniq(files.flatMap((f) => [f, `${path.posix.dirname(f)}/`])).filter((f) => !known.has(f) && !existsSync(f))
}

/**
 * 撤掉账上的每一处；用户改过的（没 force）、读不通和拆不出来的留着，返回留下的。
 * 账是空的又 force：账本丢了，用户确认过，按文件里的标记找出来撤。commit 是记账，没记成就都退回（同 applyWrites）
 */
export function undoWrites(
  cli: string,
  m: AgentMount,
  force: boolean,
  commit?: (left: MountWrite[]) => Promise<void>,
): Promise<{ left: MountWrite[] }> {
  const def = getCli(cli)
  if (!def) return Promise.reject(new Error(t('没有这个 Agent：{cli}', { cli })))
  return outsideScope(cli, scopeOf(def), async () => {
    const writes = m.writes.length || !force ? m.writes : await straysOf(def)
    return settled((ch) => undoOnce(ch, def, { ...m, writes }, force, commit))
  })
}

async function undoOnce(
  ch: Changes,
  def: CliDefinition,
  m: AgentMount,
  force: boolean,
  commit?: (left: MountWrite[]) => Promise<void>,
) {
  const left: MountWrite[] = []
  const created = new Set(m.created)
  const texts = m.writes.filter(isText)
  for (const file of uniq(texts.map((w) => w.file))) {
    const mine = texts.filter((w) => w.file === file)
    let was: string | undefined
    try {
      was = await load(file, mine[0].kind)
    } catch (e) {
      // 读不通的不敢改：留在账上，修好以后再撤
      log.warn('mounts', (e as Error).message)
      left.push(...mine)
      continue
    }
    if (was === undefined) continue
    const r = undoText(was, mine, { force, created: created.has(file) })
    left.push(...r.left)
    try {
      await ch.text(file, was, r.text)
    } catch (e) {
      throw e instanceof StaleFile ? e : fileError(file, e)
    }
  }
  for (const w of m.writes.filter(isLink)) await undoLink(ch, w)
  if (!left.some((w) => w.kind === 'json-key')) await dropEchoes(ch, def, marketDirs(m.writes), created)
  await commit?.(left)
  // 目录最后删：前面任何一步退回时，文件和链接还要放回这些目录里
  await dropEmptyDirs([...created].filter((f) => f.endsWith('/')).map((f) => f.slice(0, -1)))
  return { left }
}

/** 这几处登记的市场目录 */
const marketDirs = (ws: readonly (Want | MountWrite)[]) =>
  ws.flatMap((w) => (w.kind === 'json-key' ? (marketDir(w.value) ?? []) : []))

/** 登记撤掉、换了地方以后，CLI 自己记下来的市场（指着 dirs 的）和插件也清掉；已经被别的登记换成指向别处的不动 */
async function dropEchoes(ch: Changes, def: CliDefinition, dirs: string[], created: ReadonlySet<string>) {
  if (!dirs.length) return
  for (const group of echoesOf(def)) {
    let ours = true
    for (const [i, { file, path: at }] of group.entries()) {
      try {
        const was = await readRaw(file)
        const now = was === undefined ? undefined : jsonAt(was, at)
        if (!i) ours = now === undefined || mentions(now, dirs)
        if (was !== undefined && ours) await ch.text(file, was, undoEcho(was, at, created.has(file)))
      } catch (e) {
        if (e instanceof StaleFile) throw e
        // 这几个文件是 CLI 自己的记录，清不掉不影响卸下：登记已经没了，它不会再去加载
        log.warn('mounts', '它自己记下的市场没能清掉', { file, error: (e as Error).message })
      }
    }
  }
}
