/**
 * 往 CLI 全局配置里接一条别人的 MCP 服务，和取消（ADR 0115：UEToVS、EmmyLua 这类和插件一起用的独立工具）。
 * 和 cli-entry.ts 的 installCliMcp 同一个用处，两点不同：写进去的要和那个工具自己的安装器一字不差，
 * 所以能多带字段（Codex 的 env_vars）、空的 args 也照写；别的内容一个字节不动，取消后和接上之前逐字相同——
 * mcp-store 那边会顺手把整份文件的空行压掉。
 *
 * 不记账（卸下挂载时不跟着删），原文有没有结尾换行就记在文件里：没有的，写进去的这一段也不带
 */
import { isDeepStrictEqual } from 'node:util'
import type { CliDefinition } from '../../shared/clis.ts'
import { t } from '../../shared/i18n.ts'
import { McpServer } from '../../shared/library.ts'
import { mcpServerObject, tomlKey } from '../../shared/mcp-library/inject.ts'
import { tomlBlock } from '../../shared/mcp-library/manual.ts'
import { outsideScope } from '../cli/outside.ts'
import { cliMcpFile, mcpManagedClis } from '../mcp-store.ts'
import { covers, dropJsonKey, jsonAt, setJsonKey } from '../mounts/edit/json.ts'
import { FileError } from '../mounts/edit/errors.ts'
import { readRaw } from '../mounts/edit/read.ts'
import { appendTomlTable, parseTomlText, removeTomlTable, tomlAt, tomlTableState } from '../mounts/edit/toml.ts'
import { settled } from '../mounts/pointers/apply.ts'
import { StaleFile } from '../mounts/pointers/files.ts'
import { fileError, takenError } from '../mounts/pointers/messages.ts'

export interface ExactEntry {
  name: string
  command?: string
  args?: string[]
  url?: string
  /** 条目里多出来的字段，照原样写 */
  fields?: Record<string, unknown>
}

/** same 一样；more 我们写的都在、另外多了几项（用户在那个 CLI 里给工具设的放行）；other 同名但不是这一条 */
export type EntryMatch = 'same' | 'more' | 'other'

type Def = ReturnType<typeof mcpManagedClis>[number]
const defOf = (cli: CliDefinition): Def => {
  const d = mcpManagedClis().find((x) => x.id === cli.id)
  if (!d) throw new Error(t('{cli} 没有能写 MCP 服务的配置文件', { cli: cli.name }))
  return d
}

function parts(d: Def, e: ExactEntry) {
  const sv = McpServer.parse({
    name: e.name,
    transport: e.url ? 'http' : 'stdio',
    command: e.command ?? '',
    args: e.args ?? [],
    url: e.url ?? '',
  })
  // args 写了个空的也是一种写法：对方的安装器就是这么写的，照写，两边都认得出是同一条
  const extra = { ...(e.args && !e.args.length && !e.url && { args: [] }), ...e.fields }
  const s = d.mcpStore
  return {
    toml: s.format === 'toml',
    table: `${s.key}.${tomlKey(e.name)}`,
    path: [s.key, e.name],
    block: tomlBlock(sv, s, extra),
    value: { ...mcpServerObject(sv, s), ...extra },
  }
}
type Parts = ReturnType<typeof parts>

/** 配置里这个名字的原样和我们要写的 */
const nowOf = (text: string, p: Parts) => (p.toml ? tomlAt(text, p.table) : jsonAt(text, p.path))
const wantOf = (p: Parts) => (p.toml ? tomlAt(p.block, p.table) : p.value)

const written = (p: Parts, pad = 1) => ({ table: p.table, text: `${p.block}\n`, pad })

function matchOf(text: string, p: Parts): EntryMatch | undefined {
  const now = nowOf(text, p)
  if (now === undefined) return undefined
  if (isDeepStrictEqual(now, wantOf(p)))
    // 用户在这一段里写了注释：删掉会一起没掉，也算多了东西
    return p.toml && tomlTableState(text, written(p)) !== 'ok' ? 'more' : 'same'
  return covers(now, wantOf(p)) ? 'more' : 'other'
}

/** 这个 CLI 的全局配置里有没有这一条；读不通当没有（要写的时候会说清楚） */
export async function exactEntryMatch(cli: CliDefinition, e: ExactEntry): Promise<EntryMatch | undefined> {
  const d = defOf(cli)
  try {
    return matchOf((await readRaw(cliMcpFile(d))) ?? '', parts(d, e))
  } catch {
    return undefined
  }
}

function added(text: string, p: Parts): string {
  if (!p.toml) return setJsonKey(text, p.path, p.value).text
  const out = appendTomlTable(text, p.table, p.block).text
  return text.endsWith('\n') ? out : out.replace(/\r?\n$/, '')
}

/** 拿掉以后的内容；拆不出来（写成了内联表这类）抛错 */
function dropped(text: string, p: Parts): string {
  if (!p.toml) return dropJsonKey(text, p.path, { made: [], blank: [] })
  const out = removeTomlTable(text, written(p, text.endsWith('\n') ? 1 : 2))
  if (out === undefined) throw new FileError('shape', p.table)
  return out
}

/** 改一个 CLI 的全局配置：整份读通、算好再写；写的那一刻文件被别的程序改过就重来 */
function edit(cli: CliDefinition, e: ExactEntry, next: (text: string | undefined, p: Parts, file: string) => string) {
  const d = defOf(cli)
  const file = cliMcpFile(d)
  const p = parts(d, e)
  return outsideScope(cli.id, 'mcp-store', () =>
    settled(async (ch) => {
      try {
        const was = await readRaw(file)
        const text = next(was, p, file)
        if (text === (was ?? '')) return
        // 原来没有这个文件、接上时才新建的（结尾带换行），撤空了就删掉；用户自己的空文件留着
        await ch.text(file, was, !text && was?.endsWith('\n') ? undefined : text)
      } catch (err) {
        throw err instanceof StaleFile || err instanceof Refused ? err : fileError(file, err)
      }
    }),
  )
}
/** 已经写好了给用户看的话，不再套一层「写不进」 */
class Refused extends Error {}

/** 接上。已经有一样的不动；同名的是别的东西时抛错，不覆盖 */
export async function putExactEntry(cli: CliDefinition, e: ExactEntry): Promise<void> {
  await edit(cli, e, (was, p, file) => {
    const text = was ?? ''
    if (p.toml) parseTomlText(text)
    const now = matchOf(text, p)
    if (now === 'other') throw new Refused(takenError(file, e.name).message)
    if (now) return text
    const out = added(text, p)
    return was === undefined && p.toml ? `${out}\n` : out
  })
}

/** 取消。只删和我们写的一样的；多了几项的要 force（用户看过提示），不是这一条的不删 */
export async function dropExactEntry(cli: CliDefinition, e: ExactEntry, o: { force?: boolean } = {}): Promise<void> {
  await edit(cli, e, (was, p, file) => {
    const now = was === undefined ? undefined : matchOf(was, p)
    if (!now) return was ?? ''
    if (now === 'other')
      throw new Refused(
        t('{file} 里的「{name}」和面板会写的不一样，是你自己配的，面板不删它：要去掉就手动删', { file, name: e.name }),
      )
    if (now === 'more' && !o.force)
      throw new Refused(t('{file} 里的「{name}」多了几项你自己加的设置，确认后再一起删', { file, name: e.name }))
    return dropped(was!, p)
  })
}
