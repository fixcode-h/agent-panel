import { setChild } from '../../../shared/children/task-child.ts'
import { splitTurns } from '../../../shared/conv-changes.ts'
import type { CutTurn, FileChange, Task, TaskMessage } from '../../../shared/schema.ts'
import { leftFiles } from '../../../shared/turn/left-files.ts'
import { isKept } from '../../../shared/turn/unkept.ts'
import { isolated } from '../helpers.ts'
import { mineOnly } from './mine-only.ts'

/** 这一轮撤光了，也没合回过父对话：要记着的只有「撤掉过」这件事 */
const allGone = ({ turnChanges: c }: CutTurn) => !c.mergedAt && !leftFiles(c).length

/**
 * 子对话撤回、重新生成截掉几轮时，把那几轮里还要用的改动记录留下来（TaskChild.cutTurns，谁在读见 shared/turn/turn-records.ts）。
 * tk 是截好的那份，就地写；before 是截之前的消息，undone 是连文件一起撤掉了的那几轮（总结消息的 id）。
 * 撤光了的只留最近一轮：反复重新生成的，不一轮一轮攒着
 */
export function keepCutTurns(tk: Task, before: TaskMessage[], dir: string, undone: string[]) {
  if (!tk.parentTaskId) return
  const at = new Date().toISOString()
  const stays = new Set(tk.messages.map((m) => m.id))
  const cut = splitTurns(before).flatMap(({ messages, record }) => {
    const c = record?.turnChanges
    if (!record || !c || stays.has(record.id)) return []
    // 留底是按对话记的，里面没有别人改的
    const sole = isolated(tk) || !dir || c.spans.some(isKept)
    const files = sole ? c.files : ownIn(messages, dir, c.files)
    if (!files.length) return []
    return [
      {
        id: record.id,
        at: record.at,
        turnChanges: { ...c, files, ...(undone.includes(record.id) && { revertedAt: at }) },
      },
    ]
  })
  const all = [...(tk.child?.cutTurns ?? []), ...cut]
  const last = all.filter(allGone).at(-1)
  const kept = all.filter((c) => c === last || !allGone(c))
  setChild(tk, { cutTurns: kept.length ? kept : undefined })
}

/**
 * git 项目里和父对话共用目录的：那段时间里别人改的也在记录里，是不是它改的要看这一轮的工具调用。
 * 工具调用跟着消息截掉了，之后没法再看，趁现在筛
 */
function ownIn(messages: TaskMessage[], dir: string, files: FileChange[]) {
  const own = new Set(mineOnly({ messages }, dir)(files.map((f) => f.path)))
  return files.filter((f) => own.has(f.path))
}
