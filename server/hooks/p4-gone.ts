/**
 * P4 项目里 Agent 删掉、改名的文件（补丁里的 Delete File / Move to，命令里的 rm、mv……）登记成 p4 delete / p4 move，
 * 内置钩子 p4-auto-open 的一半（./p4-open.ts）。以前只有新建和修改自动进 P4：删掉的文件在 P4 里还是「编辑」、改名只多出一个新文件，
 * 提交时旧文件留在库里，同事更新下来还是老样子（2026-12-23）。
 *
 * 工具前记下会动到哪些，工具后看磁盘：真没了、真挪过去了才登记，只改 P4 的记录（-k）、不碰本地文件。
 * 只认命令里写明的，脚本里删的看不出来
 */
import { existsSync } from 'node:fs'
import path from 'node:path'
import type { HookFacts } from '../../shared/hooks/index.ts'
import { patchMoves } from '../../shared/hooks/patch.ts'
import type { P4Run } from '../p4-split.ts'
import { relIn } from '../turn/keep/ledger.ts'
import { recordOnDisk, type Recorded } from '../vcs/tracked-files.ts'
import { shellCommands } from './guards.ts'
import { commandFiles, type FileMove } from './shell-moves.ts'

export interface MayGo {
  files: string[]
  moves: FileMove[]
  /** 留在原处、内容会变的：跑之前要签出（./shell-moves.ts 的 CommandFiles） */
  over: string[]
  edited: string[]
}

/** 工具前：这次调用可能删掉、改名的文件，都是现在还在的。cwd 是项目根，edits 是改文件工具点名的（绝对路径） */
export async function mayGo(cwd: string, facts: HookFacts, edits: string[]): Promise<MayGo | undefined> {
  const kind = facts.tool?.kind
  const start = facts.cwd ?? cwd
  if (kind === 'edit') {
    const files = edits.filter((f) => existsSync(f))
    const moves = patchMoves(facts.tool!.input).map((m) => ({
      from: path.resolve(start, m.from),
      to: path.resolve(start, m.to),
      dir: false,
    }))
    return files.length ? { files, moves, over: [], edited: [] } : undefined
  }
  if (kind !== 'shell') return undefined
  const { gone, moves, over, edited } = await commandFiles(cwd, shellCommands(facts), start)
  return [gone, moves, over, edited].some((x) => x.length) ? { files: gone, moves, over, edited } : undefined
}

/** 工具后：磁盘上真没了、真挪过去了的登记进 P4；一个都没有时不跑 p4，返回 undefined */
export async function recordGone(run: P4Run, cwd: string, may: MayGo): Promise<Recorded | undefined> {
  const gone: { path: string; dir?: boolean }[] = may.files.filter((f) => !existsSync(f)).map((f) => ({ path: f }))
  const moves: FileMove[] = []
  for (const m of may.moves) {
    if (existsSync(m.from)) continue
    const to = m.within && existsSync(m.within) ? m.within : m.to
    if (!existsSync(to)) continue
    // 挪到项目外、面板放临时文件的 .tmp/：在项目里就是删掉了，不替它在那边新建
    if (relIn(cwd, to)) moves.push({ from: m.from, to, dir: m.dir })
    else gone.push({ path: m.from, dir: m.dir })
  }
  return gone.length || moves.length ? recordOnDisk(run, gone, moves) : undefined
}

/** 列文件名最多几个：删掉一个大目录时不能把提示撑满 */
const SHOWN = 10
const some = (list: string[]) =>
  `${list.slice(0, SHOWN).join('、')}${list.length > SHOWN ? ` 等 ${list.length} 个` : ''}`

/** 补给模型的话：登记了哪些，没登记上的自己怎么补 */
export function goneNote(r: Recorded, rel: (f: string) => string): string {
  const done = [
    r.deleted.length && `删除 ${some(r.deleted.map(rel))}`,
    r.moved.length && `改名 ${some(r.moved.map((m) => `${rel(m.from)} → ${rel(m.to)}`))}`,
  ].filter(Boolean)
  return [
    done.length &&
      `【面板】已登记进 P4 的 changelist（本来就打开着的留在原来那个）：${done.join('；')}。不用再自己 p4 delete / p4 move。`,
    r.ignored.length &&
      `【面板】${some(r.ignored.map(rel))} 是 P4 忽略的（.p4ignore），没有加进去，只登记了删掉原来的。要让它进库就告诉用户。`,
    r.many &&
      `【面板】这次删掉、挪走了 ${r.many} 个 P4 里的文件，太多了没有自动登记：自己用 p4 delete -k <目录>/... 或 p4 move -k 登记进 default changelist（-k 只改记录，文件已经不在了）。`,
    r.error &&
      `【面板】删掉、改名的文件没能都登记进 P4（${r.error}）：磁盘上已经改好，不要再改回去；自己用 p4 delete -k / p4 move -k 补上（P4 连不上就等恢复以后），并把原因原样告诉用户。`,
  ]
    .filter(Boolean)
    .join('\n')
}
