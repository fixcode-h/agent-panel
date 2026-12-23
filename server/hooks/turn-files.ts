/**
 * 每轮留底的钩子那一半（ADR 0112，server/turn/keep/）：工具前把要改的文件留一份，工具后再留改完的。只给不是 git 的项目用。
 *
 * 改文件的工具：点名了哪些就留哪些（补丁一次改好几个、改名、删除都在里面）。
 * 命令：看得出动哪些文件的也先留底——`sed -i`、`p4 edit`（马上要改）、删除、改名、复制盖掉的；
 * 其余的（脚本、生成代码、格式化）只记下它什么时候跑过，收尾时列出改了哪些（server/turn/keep/commands.ts）。
 * 放在工具前管线的最后：前面有谁拒绝，这次改动就不会发生
 */
import { readdir, stat } from 'node:fs/promises'
import path from 'node:path'
import { globMatch } from '../../shared/hooks/defs.ts'
import type { HookFacts } from '../../shared/hooks/index.ts'
import type { ShellCommand } from '../../shared/shell/commands.ts'
import { deletionOf } from '../../shared/shell/deletions.ts'
import { commandEnds, commandStarts, skipped } from '../turn/keep/commands.ts'
import { keepAfter, keepBefore, relIn } from '../turn/keep/ledger.ts'
import type { P4AutoOpen } from './p4-open.ts'
import { editTargets } from './guards-edit.ts'
import { dirsAt, resolveSearchPath, shellCommands } from './guards.ts'
import { shellWriteTargets } from './shell-write-targets.ts'

/** 一条命令整个删掉、挪走目录时，最多留这么多个文件的底；再多的只记样子，卡片上照实标没有留底 */
const KEEP_MAX = 200
const LOOK_MAX = 1_000

export interface TurnFilesHook {
  before: (facts: HookFacts) => Promise<void>
  after: (facts: HookFacts) => Promise<void>
}

/** p4 是同一次 CLI 调用的自动签出（没开就不给）；commands 为假（只读角色）时不管命令 */
export function turnFilesHook(o: {
  taskId: string
  cwd: string
  p4?: Pick<P4AutoOpen, 'was'>
  commands: boolean
}): TurnFilesHook {
  // 工具前算出来的，工具后照着收：目录已经删掉、挪走了，那时再算就算不出来了
  const waiting = new Map<string, string[]>()
  const id = (f: HookFacts) => f.tool?.id ?? ''
  return {
    before: async (facts) => {
      const kind = facts.tool?.kind
      if (kind !== 'edit' && (kind !== 'shell' || !o.commands)) return
      const abs = new Set(editTargets(facts).map((f) => path.resolve(o.cwd, f)))
      let rest: string[] = []
      if (kind === 'shell') {
        for (const f of shellWriteTargets(commandText(facts))) abs.add(path.resolve(o.cwd, f))
        const moved = await commandTargets(o.cwd, shellCommands(facts))
        for (const f of moved.slice(0, KEEP_MAX)) abs.add(f)
        rest = moved.slice(KEEP_MAX)
      }
      waiting.set(id(facts), [...abs])
      const on = await keepBefore(
        o.taskId,
        [...abs].map((f) => ({ abs: f, p4: o.p4?.was(f) })),
      )
      // 没在记的（工作流运行）没人来收命令那份：记了会一直盯着项目目录
      if (kind === 'shell' && on) await commandStarts(o.taskId, o.cwd, commandText(facts), facts.tool?.id, rest)
    },
    after: async (facts) => {
      const files = waiting.get(id(facts))
      waiting.delete(id(facts))
      if (files?.length) await keepAfter(o.taskId, files)
      // 放到后台接着跑的：命令还没完，算到这一轮结束
      if (facts.tool?.kind === 'shell' && !facts.tool.input.run_in_background) commandEnds(o.taskId, facts.tool.id)
    },
  }
}

const commandText = (facts: HookFacts) => String(facts.tool?.input.command ?? '')

/** 改名、复制的写法：最后一个参数是去处。ren / rename-item 的新名字是相对原来那个目录的 */
const MOVES = /^(mv|move|move-item|mi|ren|rename|rename-item|rni)$/
const COPIES = /^(cp|copy|copy-item|cpi)$/

/** 这几条命令要删、要挪、要盖掉的文件（绝对路径，在项目目录里的）；目录算里面的文件 */
async function commandTargets(cwd: string, cmds: ShellCommand[]): Promise<string[]> {
  const out = new Set<string>()
  const add = (f: string) => void (relIn(cwd, f) && out.size < LOOK_MAX && out.add(f))
  for (const c of cmds) {
    if (c.guess || c.opaque) continue
    const sub = c.sub?.sub ?? ''
    const vcsMove = /^(p4|svn)$/.test(c.prog) && /^(move|mv|rename|ren)$/.test(sub)
    const moves = vcsMove || MOVES.test(c.prog)
    const gone = deletionOf(c)?.targets ?? []
    const args = (vcsMove ? c.sub!.args : c.args).filter((a) => !a.startsWith('-'))
    if (!gone.length && !((moves || COPIES.test(c.prog)) && args.length > 1)) continue
    for (const dir of dirsAt(cwd, c)) {
      for (const t of gone) for (const f of await filesAt(cwd, resolveSearchPath(dir, t))) add(f)
      if (gone.length) continue
      const from = args.slice(0, -1).map((a) => resolveSearchPath(dir, a))
      const renames = /^(ren|rename-item|rni)$/.test(c.prog)
      const to = resolveSearchPath(renames ? path.dirname(from[0]) : dir, args.at(-1)!)
      const into = await stat(to).then(
        (s) => s.isDirectory(),
        () => false,
      )
      for (const src of from) {
        const base = into ? path.join(to, path.basename(src)) : to
        for (const f of await filesAt(cwd, src)) {
          if (moves) add(f)
          // 通配符（`mv a/*.txt b/`）的每个文件各落在去处下面
          add(
            /[*?]/.test(src)
              ? path.join(to, path.basename(f))
              : f === src
                ? base
                : path.join(base, path.relative(src, f)),
          )
        }
      }
    }
  }
  return [...out]
}

/** 一个参数指的是哪些文件：文件本身；目录里的全部（生成物、依赖这类目录不看）；最后一段带通配符的按名字挑 */
async function filesAt(cwd: string, abs: string): Promise<string[]> {
  if (!relIn(cwd, abs)) return []
  const name = path.basename(abs)
  const glob = /[*?]/.test(name)
  if (/[*?]/.test(glob ? path.dirname(abs) : abs)) return []
  if (!glob) {
    const st = await stat(abs).catch(() => null)
    if (!st?.isDirectory()) return st ? [abs] : []
  }
  const top = glob ? path.dirname(abs) : abs
  const out: string[] = []
  const queue = [top]
  while (queue.length && out.length < LOOK_MAX) {
    const dir = queue.shift()!
    for (const e of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
      if (glob && dir === top && !globMatch(name, e.name)) continue
      const f = path.join(dir, e.name)
      if (e.isFile()) out.push(f)
      else if (e.isDirectory() && !skipped(`${relIn(cwd, f)}/x`)) queue.push(f)
    }
  }
  return out.slice(0, LOOK_MAX)
}
