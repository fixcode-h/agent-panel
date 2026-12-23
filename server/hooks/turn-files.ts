/**
 * 每轮留底的钩子那一半（ADR 0112，server/turn/keep/）：工具前把要改的文件留一份，工具后再留改完的。只给不是 git 的项目用。
 *
 * 改文件的工具：点名了哪些就留哪些（补丁一次改好几个、改名、删除都在里面）。
 * 命令：看得出动哪些文件的也先留底——`sed -i`、`p4 edit`（马上要改）、删除、改名、复制盖掉的；
 * 其余的（脚本、生成代码、格式化）只记下它什么时候跑过，收尾时列出改了哪些（server/turn/keep/commands.ts）。
 * 放在工具前管线的最后：前面有谁拒绝，这次改动就不会发生
 */
import path from 'node:path'
import type { HookFacts } from '../../shared/hooks/index.ts'
import { commandEnds, commandStarts } from '../turn/keep/commands.ts'
import { keepAfter, keepBefore } from '../turn/keep/ledger.ts'
import type { P4AutoOpen } from './p4-open.ts'
import { editTargets } from './guards-edit.ts'
import { shellCommands } from './guards.ts'
import { commandFiles } from './shell-moves.ts'
import { shellWriteTargets } from './shell-write-targets.ts'

/** 一条命令整个删掉、挪走目录时，最多留这么多个文件的底；再多的只记样子，卡片上照实标没有留底 */
const KEEP_MAX = 200

export interface TurnFilesHook {
  before: (facts: HookFacts) => Promise<void>
  after: (facts: HookFacts) => Promise<void>
}

/** p4 是同一次 CLI 调用的自动签出（没开就不给）；commands 为假（只读角色）时不管命令 */
export function turnFilesHook(o: {
  taskId: string
  cwd: string
  p4?: Pick<P4AutoOpen, 'was' | 'change'>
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
        const { files } = await commandFiles(o.cwd, shellCommands(facts))
        for (const f of files.slice(0, KEEP_MAX)) abs.add(f)
        rest = files.slice(KEEP_MAX)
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
      if (files?.length)
        // 命令删掉、改名的，跑完登记进 P4 那一下才知道它原来是什么样
        await keepAfter(o.taskId, files, (f) => ({ p4: o.p4?.was(f), cl: o.p4?.change(f) }))
      // 放到后台接着跑的：命令还没完，算到这一轮结束
      if (facts.tool?.kind === 'shell' && !facts.tool.input.run_in_background) commandEnds(o.taskId, facts.tool.id)
    },
  }
}

const commandText = (facts: HookFacts) => String(facts.tool?.input.command ?? '')
