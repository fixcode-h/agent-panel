/**
 * 不依赖面板的清理脚本（ADR 0113）：直接删掉面板文件夹、或者面板起不来的人，用它把各 Agent 配置里面板写的几处撤干净。
 * 用法：node unmount.mjs（挂载目录里有一份，Release 里也有）。只用 Node 自带模块，不联网。
 *
 * 照数据目录里的账本撤；账本没了就按标记和固定名字找（--force 时两样都做）。用户改过的不动，--force 才一起撤。
 * 本文件由 scripts/gen-unmount.mjs 打成 scripts/unmount-agents.mjs，改了这里或 ./edit/ 要重新生成
 */
import { existsSync } from 'node:fs'
import { chmod, readFile, rename, rm, rmdir, stat, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import path from 'node:path'
import { MOUNT_FILES } from '../../shared/external/files.ts'
import type { AgentMount, MountWrite } from '../../shared/mounts/ledger.ts'
import type { MountPointer } from '../../shared/mounts/pointer-schema.ts'
import { MOUNT_NAME } from '../../shared/mounts/name.ts'
import { expandPath } from '../cli/expand-path.ts'
import { FileError } from './edit/errors.ts'
import { jsonAt } from './edit/json.ts'
import { linkState, linkTarget, removeLink } from './edit/link.ts'
import { namesOf, readRaw, realPlace } from './edit/read.ts'
import {
  docStrays,
  entryStrays,
  fillMarket,
  hookStrays,
  marketDir,
  marketStrays,
  type EntryStore,
} from './edit/strays.ts'
import { checkText, mentions, placeOf, undoEcho, undoText, type LinkWrite, type TextWrite } from './edit/writes.ts'

/** 一个能挂的 Agent：从 CLI 定义里取的几样，打包时写进来 */
export interface UnmountTarget {
  id: string
  name: string
  doc: string
  pointers: MountPointer[]
  store?: EntryStore & { file: string }
}
declare const __TARGETS__: UnmountTarget[]

type Mount = Pick<AgentMount, 'writes' | 'created'>
const en = /^en/i.test(process.env.LC_ALL || process.env.LANG || Intl.DateTimeFormat().resolvedOptions().locale)
const say = (zh: string, english: string) => console.log(en ? english : zh)
const slash = (p: string) => p.replaceAll('\\', '/')
const place = (t: string) => slash(expandPath(t))

interface Options {
  data: string
  force: boolean
  dry: boolean
  only?: string
}

function options(argv: string[]): Options | undefined {
  const value = (name: string) => {
    const i = argv.indexOf(name)
    return i >= 0 ? argv[i + 1] : undefined
  }
  const known = ['--data', '--agent', '--force', '--dry-run']
  const bad = argv.find((a, i) => !known.includes(a) && !['--data', '--agent'].includes(argv[i - 1] ?? ''))
  if (bad) {
    say(
      [
        '把 Agent 面板写进各 Agent（Claude Code、Codex……）配置里的几处全部撤掉。先关掉面板再用。',
        '  --dry-run      只列出会改哪些文件，不动',
        '  --force        你自己改过的那几处也一起撤',
        '  --agent <id>   只撤一个，例如 claude、codex',
        '  --data <目录>  面板的数据目录，默认按脚本所在位置找，再找 ~/.agent-panel',
      ].join('\n'),
      [
        'Remove everything Agent Panel wrote into the config of your agents (Claude Code, Codex, ...). Quit the panel first.',
        '  --dry-run      only list the files that would change',
        '  --force        also remove the places you edited yourself',
        '  --agent <id>   only one agent, e.g. claude or codex',
        '  --data <dir>   data folder of the panel. Default: next to this script, then ~/.agent-panel',
      ].join('\n'),
    )
    process.exitCode = ['--help', '-h'].includes(bad) ? 0 : 1
    return undefined
  }
  // 挂载目录里的那一份：<数据目录>/mount/unmount.mjs
  const here = path.dirname(path.resolve(process.argv[1] ?? '.'))
  const beside = path.basename(here) === 'mount' ? path.dirname(here) : undefined
  return {
    data: path.resolve(
      value('--data') ?? beside ?? process.env.AGENT_PANEL_DATA ?? path.join(homedir(), '.agent-panel'),
    ),
    force: argv.includes('--force'),
    dry: argv.includes('--dry-run'),
    ...(value('--agent') && { only: value('--agent') }),
  }
}

/** 先写在旁边再改名换上；权限照原来的 */
async function put(file: string, text: string, mode?: number) {
  const real = await realPlace(file)
  const keep = mode ?? (await stat(real)).mode & 0o777
  const tmp = `${real}.${process.pid}.tmp`
  try {
    await writeFile(tmp, text, { mode: keep })
    if (process.platform !== 'win32') await chmod(tmp, keep)
    await rename(tmp, real)
  } catch (e) {
    await rm(tmp, { force: true })
    throw e
  }
}

/** 换成新内容；undefined 是删掉 */
async function change(o: Options, file: string, was: string, next: string | undefined) {
  if (next === was) return
  if (next === undefined)
    say(`  删除 ${file}（面板新建的，已经空了）`, `  delete ${file} (created by the panel, now empty)`)
  else say(`  改回 ${file}`, `  restore ${file}`)
  if (o.dry) return
  if (next === undefined) await rm(await realPlace(file), { force: true })
  else await put(file, next)
}

const isLink = (w: MountWrite): w is LinkWrite => w.kind === 'link'

async function undoTexts(o: Options, m: Mount, force: boolean): Promise<MountWrite[]> {
  const left: MountWrite[] = []
  const texts = m.writes.filter((w): w is TextWrite => !isLink(w))
  for (const file of new Set(texts.map((w) => w.file))) {
    const mine = texts.filter((w) => w.file === file)
    try {
      const was = await readRaw(file)
      if (was === undefined) continue
      checkText(mine[0].kind, was)
      const r = undoText(was, mine, { force, created: m.created.includes(file) })
      await change(o, file, was, r.text)
      left.push(...r.left)
      if (r.left.length)
        say(`  没动 ${file} 里被改过的 ${r.left.length} 处`, `  kept ${r.left.length} edited place(s) in ${file}`)
    } catch (e) {
      const why = e instanceof FileError ? e.detail : (e as Error).message
      say(`  没能处理 ${file}：${why}`, `  could not handle ${file}: ${why}`)
      left.push(...mine)
    }
  }
  return left
}

async function undoLinks(o: Options, m: Mount) {
  for (const w of m.writes.filter(isLink)) {
    const now = await linkState(w.file, w.target)
    if (now !== 'ok') continue
    say(`  删除 ${w.file}（指到 ${w.target}）`, `  delete ${w.file} (points to ${w.target})`)
    if (!o.dry) await removeLink(w.file)
  }
}

/** CLI 跟着登记自己记下来的市场和插件；市场指着别处的不动 */
async function undoEchoes(o: Options, target: UnmountTarget, m: Mount) {
  const dirs = m.writes.flatMap((w) => (w.kind === 'json-key' ? (marketDir(w.value) ?? []) : []))
  if (!dirs.length) return
  for (const p of target.pointers) {
    if (p.kind !== 'plugin-market') continue
    let ours = true
    for (const [i, k] of p.known.entries()) {
      const file = place(k.file)
      const at = k.path.map((x) => fillMarket(x))
      try {
        const was = await readRaw(file)
        const now = was === undefined ? undefined : jsonAt(was, at)
        if (!i) ours = now === undefined || mentions(now, dirs)
        if (was !== undefined && ours) await change(o, file, was, undoEcho(was, at, m.created.includes(file)))
      } catch {
        // CLI 自己的记录，读不通就算了：登记已经撤掉，它不会再去加载
        continue
      }
    }
  }
}

/** 不看账本，按标记和固定名字在它的配置里找 */
async function straysOf(target: UnmountTarget): Promise<MountWrite[]> {
  const read = async (file: string) => (await readRaw(file).catch(() => undefined)) ?? ''
  const doc = place(target.doc)
  const out = docStrays(await read(doc), doc, 'pointer')
  for (const p of target.pointers) {
    if (p.kind === 'plugin-market') {
      const file = place(p.settings)
      out.push(...marketStrays(await read(file), file, p))
    } else if (p.kind === 'skills-link') {
      const file = `${place(p.dir)}/${MOUNT_NAME}`
      const now = await linkTarget(file)
      if (now && (await linkState(file, '')) === 'panel')
        out.push({ kind: 'link', file, target: slash(now.to), mode: now.mode })
    } else if (p.kind === 'mcp-entries' && target.store) {
      const file = place(target.store.file)
      out.push(...entryStrays(await read(file), file, target.store))
    } else if (p.kind === 'hook-tables') {
      const file = place(p.file)
      out.push(...hookStrays(await read(file), namesOf(file), p))
    }
  }
  return out
}

/** 连面板用的凭据、上次的工具清单：指向撤干净了才删，配置里还留着那一条时删了它会一直报错 */
async function dropAccess(o: Options, cli: string) {
  const { keys, tools } = MOUNT_FILES
  for (const f of [`${keys}/${cli}.json`, `${tools}/${cli}`])
    await rm(path.join(o.data, 'mount', f), { recursive: true, force: true })
}

/** 旧账本（CLI → 一条，只记那一段）和新的都认；没有、读不懂返回空 */
function mountsOf(raw: unknown): Record<string, Mount> | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const v = raw as { version?: number; agents?: Record<string, Mount> } & Record<string, unknown>
  if (v.version === 2)
    return Object.fromEntries(
      Object.entries(v.agents ?? {}).map(([cli, m]) => [
        cli,
        { ...m, writes: m.writes ?? [], created: m.created ?? [] },
      ]),
    )
  const old = Object.entries(v).filter(([, r]) => typeof (r as { hash?: unknown })?.hash === 'string')
  return Object.fromEntries(
    old.map(([cli, r]) => {
      const { file, hash, style, pad } = r as Extract<MountWrite, { kind: 'doc' }>
      return [cli, { writes: [{ kind: 'doc', file, hash, style, pad }], created: [file] } as Mount]
    }),
  )
}

async function main() {
  const o = options(process.argv.slice(2))
  if (!o) return
  const file = path.join(o.data, 'config/agent-mounts.json')
  let raw: unknown
  try {
    raw = JSON.parse(await readFile(file, 'utf8'))
  } catch {
    raw = undefined // 账本不在或坏了：下面按标记找
  }
  const ledger = mountsOf(raw)
  if (ledger) say(`按账本撤：${file}`, `Using the record in ${file}`)
  else
    say(
      `没有找到账本（${file}），按面板的标记在各 Agent 的配置里找`,
      `No record found (${file}), looking for the marks of the panel in each agent's config`,
    )
  const next: Record<string, unknown> = {}
  let kept = 0
  let done = 0
  let others = 0
  for (const target of __TARGETS__) {
    const had = ledger?.[target.id]
    if (o.only && o.only !== target.id) {
      if (had) next[target.id] = had
      continue
    }
    const todo: Mount[] = had ? [had] : []
    let still = false
    // 照账撤完再找一遍：账本没了、或者用户要求撤干净
    for (let i = 0; i < 2; i++) {
      const m = i ? (ledger && !o.force ? undefined : { writes: await straysOf(target), created: [] }) : todo[0]
      // 只列不改时，账上的那几处还在文件里，会被再找出来一遍
      if (!m?.writes.length || (i && had && o.dry)) continue
      say(`${target.name}：`, `${target.name}:`)
      // 按标记找出来的没有原来的内容可比，看不出改没改过：标记在就撤
      const left = await undoTexts(o, m, o.force || i > 0)
      await undoLinks(o, m)
      if (!left.some((w) => w.kind === 'json-key')) await undoEchoes(o, target, m)
      const dirs = m.created.filter((f) => f.endsWith('/')).sort((a, b) => b.length - a.length)
      // 只删面板新建、已经空了的目录；还有东西时删不掉，正好留着
      if (!o.dry) for (const d of dirs) await rmdir(d).catch(() => {})
      // 留着的只有说明文字时，没有哪一处还会来连面板
      still ||= left.some((w) => w.kind !== 'doc' && w.kind !== 'link')
      kept += left.length
      done += m.writes.length - left.length
      if (left.length && !i) next[target.id] = { ...had, writes: left, clients: {}, leaving: true }
    }
    if (!o.dry && !still) await dropAccess(o, target.id)
    if (!ledger || o.force) continue
    // 账本丢过又新建了、或者是另一个数据目录挂的：不在这份账上，不替用户决定，但要说出来
    const known = new Set((had?.writes ?? []).map(placeOf))
    others += (await straysOf(target)).filter((w) => !known.has(placeOf(w))).length
  }
  // 面板在哪个端口：面板是被强行关掉的时候会留着
  if (!o.dry && !kept && !o.only) await rm(path.join(o.data, 'mount', MOUNT_FILES.entry), { force: true })
  // 账跟着改，面板还在的话打开看到的就是卸下以后的样子
  if (ledger && !o.dry && existsSync(file))
    await put(file, `${JSON.stringify({ version: 2, agents: next }, null, 2)}\n`, 0o600)
  if (others) {
    say(
      `另外有 ${others} 处带着面板的标记、但不在这份账本里（账本丢过，或者是另一个数据目录挂的）：加 --force 一起撤。`,
      `${others} more place(s) carry the marks of the panel but are not in this record (the record was lost, or another data folder wrote them). Use --force to remove them too.`,
    )
    process.exitCode = 2
  }
  if (!done && !kept && others) return
  if (!done && !kept) say('没有面板写的内容，什么都不用做。', 'Nothing written by the panel was found.')
  else if (o.dry) say(`会撤掉 ${done} 处。`, `Would remove ${done} place(s).`)
  else
    say(
      `撤掉了 ${done} 处。新开的会话就不再带面板的内容。`,
      `Removed ${done} place(s). New sessions no longer load anything from the panel.`,
    )
  if (kept) {
    say(
      `还有 ${kept} 处没动：你改过，或者文件读不通。改过的加 --force 一起撤；读不通的先修好再跑一次。`,
      `${kept} place(s) were kept: you edited them, or the file could not be read. Use --force to remove edited ones, or fix the file and run this again.`,
    )
    process.exitCode = 2
  }
}

await main()
