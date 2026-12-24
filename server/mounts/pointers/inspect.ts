/** 只看不写：账上的每一处现在还在不在、是不是面板写的那份、指过去的东西还在不在（ADR 0113） */
import { existsSync } from 'node:fs'
import type { CliDefinition } from '../../../shared/clis.ts'
import { findMountBlock } from '../../../shared/mounts/block.ts'
import type { AgentMount, MountWrite } from '../../../shared/mounts/ledger.ts'
import type { MountProblem, MountWriteView } from '../../../shared/mounts/schema.ts'
import { readCliServers } from '../../mcp-store.ts'
import { FileError } from '../edit/errors.ts'
import { linkState } from '../edit/link.ts'
import { readRaw } from '../edit/read.ts'
import { marketDir } from '../edit/strays.ts'
import { tablePath } from '../edit/toml.ts'
import { tomlTrusted } from '../edit/toml-items.ts'
import { checkText, writeState, type LinkWrite, type TextWrite, type Want } from '../edit/writes.ts'
import { docTarget, overridingDoc } from './doc.ts'
import { straysOf, wantsOf } from './registry.ts'
import type { PointInput } from './types.ts'

/** 这一处叫什么：键路径、表名；全局说明里的一段和链接只有一处，文件名已经说清了 */
const nameOf = (w: MountWrite): { detail?: string } =>
  w.kind === 'json-key' || w.kind === 'json-item'
    ? { detail: w.path.join('.') }
    : w.kind === 'toml-table' || w.kind === 'toml-items'
      ? { detail: w.table }
      : {}

/** 写上去的那一处指着哪个文件或目录；没有指着东西的为空 */
function targetOf(def: CliDefinition, w: TextWrite, text: string): string | undefined {
  if (w.kind === 'doc') return docTarget(def, findMountBlock(text) ?? '')
  return w.kind === 'json-key' ? marketDir(w.value) : undefined
}

async function inspectLink(w: LinkWrite): Promise<MountProblem[]> {
  const now = await linkState(w.file, w.target)
  if (now === 'none') return [{ code: 'missing', file: w.file }]
  if (now !== 'ok') return [{ code: 'changed', file: w.file }]
  return existsSync(w.target) ? [] : [{ code: 'target', file: w.file, detail: w.target }]
}

async function inspectText(def: CliDefinition, w: TextWrite): Promise<MountProblem[]> {
  const { file } = w
  try {
    const text = await readRaw(file)
    if (text === undefined) return [{ code: 'missing', file, ...nameOf(w) }]
    checkText(w.kind, text)
    const state = writeState(text, w)
    if (state !== 'ok') return [{ code: state, file, ...nameOf(w) }]
    // 不写是哪一个事件：三个都没信任时只说一次，点一次也是全部信任
    if (w.kind === 'toml-items' && tomlTrusted(text, w) === false) return [{ code: 'untrusted', file }]
    const target = targetOf(def, w, text)
    return target && !existsSync(target) ? [{ code: 'target', file, detail: target.replaceAll('\\', '/') }] : []
  } catch (e) {
    return [{ code: 'unreadable', file, detail: e instanceof FileError ? e.detail : (e as Error).message }]
  }
}

/**
 * 有问题的几处。账上什么都没有时，看文件里有没有面板的标记（extra）：别的数据目录写的，或账本丢了。
 * 账上有东西时不查 extra：同一个 Agent 只会有一份账，剩下的是别的数据目录后来写的，写的时候会拦下来问
 */
export async function inspectWrites(def: CliDefinition, m: AgentMount): Promise<MountProblem[]> {
  if (!m.writes.length) return (await straysOf(def)).map((w) => ({ code: 'extra', file: w.file, ...nameOf(w) }))
  const out: MountProblem[] = []
  const over = m.writes.some((w) => w.kind === 'doc') ? await overridingDoc(def) : undefined
  if (over) out.push({ code: 'overridden', file: over })
  for (const w of m.writes) out.push(...(w.kind === 'link' ? await inspectLink(w) : await inspectText(def, w)))
  // 同一个文件读不通只说一次
  const seen = new Set<string>()
  return out.filter((p) => {
    const id = JSON.stringify(p)
    return !seen.has(id) && !!seen.add(id)
  })
}

const nest = (path: string[], v: unknown) => path.reduceRight((x, k) => ({ [k]: x }), v)

function shown(w: Want): string {
  switch (w.kind) {
    case 'doc':
      return w.block
    case 'toml-table':
    case 'toml-items':
      return w.text
    case 'link':
      return w.target
    default:
      return JSON.stringify(nest(w.path, w.kind === 'json-item' ? [w.value] : w.value), null, 2)
  }
}

/** 页面上「会写哪几处」：没挂时是将要写的，挂着时就是现在写着的 */
export const plannedWrites = async (a: PointInput): Promise<MountWriteView[]> =>
  wantsOf(a).map((w) => ({ kind: w.kind, file: w.file, text: shown(w) }))

/**
 * 它自己的配置里已经有的同名 MCP 条目（不是面板写的）：两份同名的会互相盖住，面板那份就不挂。
 * 带着插件标记也不一定是面板写的：用户照「手动安装」自己粘的和面板写的一样，接手了卸下时还不回去，所以只认账本和说明注释；
 * 以前「一键接入」写的由调用方按接入方记录认（server/mcp-library/external.ts 的 oldExternalNames）
 */
export async function takenServers(def: CliDefinition, names: string[], m?: AgentMount): Promise<string[]> {
  if (!def.mcpStore || !names.length) return []
  const { key } = def.mcpStore
  // 读不通时当没有：写的时候会报出来，这里不挡页面
  const own = await readCliServers({ ...def, mcpStore: def.mcpStore }).catch(() => ({}))
  const ours = new Set<string>()
  for (const w of [...(m?.writes ?? []), ...(await straysOf(def))]) {
    const at = w.kind === 'toml-table' ? tablePath(w.table) : w.kind === 'json-key' ? w.path : []
    if (at[0] === key && at[1]) ours.add(at[1])
  }
  return names.filter((n) => Object.hasOwn(own, n) && !ours.has(n))
}
