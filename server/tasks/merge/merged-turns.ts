import { setChild } from '../../../shared/children/task-child.ts'
import type { Task } from '../../../shared/schema.ts'
import { leftFiles } from '../../../shared/turn/left-files.ts'
import { mergedOnce } from '../../../shared/turn/merged-back.ts'
import { turnRecords } from '../../../shared/turn/turn-records.ts'
import { t } from '../../../shared/i18n.ts'
import { diffNames, gitSnapshot } from '../../exec/git.ts'
import { mergePoint } from '../../exec/review-since.ts'
import { isolated } from '../helpers.ts'
import { readTask } from '../read.ts'
import type { TasksScope } from '../scope.ts'

/**
 * 子对话的哪几轮改动已经合回父对话了：合回时记在那几轮上（TurnChanges.mergedAt），撤销、撤回按它放不放行
 * （shared/turn/merged-back.ts）。记在每一轮上、不在对话上记一个时间：合的时候可能还有一轮在跑，那一轮说完才有改动记录，不算合过。
 * 撤回时截掉、文件留着的那几轮（TaskChild.cutTurns）一样跟着合回去，一样记
 */

/** 改过文件、没撤光、也没记过合回的几轮 */
const openTurns = (tk: Task) =>
  turnRecords(tk).filter((m) => leftFiles(m.turnChanges).length && !m.turnChanges!.mergedAt)

/** 给这几轮（总结消息的 id）记上合回了，就地改 tk */
function mark(tk: Task, ids: string[]) {
  const at = new Date().toISOString()
  for (const m of tk.messages) if (ids.includes(m.id)) m.turnChanges = { ...m.turnChanges!, mergedAt: at }
  const cut = tk.child?.cutTurns
  if (cut?.some((c) => ids.includes(c.id)))
    setChild(tk, {
      cutTurns: cut.map((c) => (ids.includes(c.id) ? { ...c, turnChanges: { ...c.turnChanges, mergedAt: at } } : c)),
    })
}

/** 分支收掉以后从父对话现在的样子重新开（edit-worktree.ts）：以前那几轮都在父对话里了，包括加这个记录之前合回的 */
export const markRebuilt = (tk: Task) => {
  if (tk.parentTaskId)
    mark(
      tk,
      openTurns(tk).map((m) => m.id),
    )
}

/**
 * 分支刚合回去（页面上合、finish_child、查分支状态时认出来的）：还没记过的几轮记上。
 * git 说「没有要合的」不等于合过：几轮改动互相抵消、改完又自己还原的，父对话里什么都没多。
 * 所以和这几轮之前的样子比一眼，一个文件都没变就不记；比不出来（快照被 git 清掉了，这几轮本来也撤不了）按合回算
 */
export async function markMergedTurns(sc: Pick<TasksScope, 'live' | 'store'>, id: string) {
  const tk = await readTask(sc, id)
  if (!tk?.parentTaskId || !isolated(tk)) return
  const turns = openTurns(tk)
  if (!turns.length) return
  const moved = await diffNames(tk.worktree!.path, turns[0].turnChanges!.spans[0]?.from ?? '', 'HEAD')
  if (moved && !turns.some((m) => m.turnChanges!.files.some((f) => moved.has(f.path)))) return
  const ids = new Set(turns.map((m) => m.id))
  const saved = await sc.store.edit(
    id,
    (now) => {
      // 问 git 的时候可能又说完一轮、撤掉一轮、分支被收掉：只记刚才看过、现在还算数的
      const left = isolated(now) ? openTurns(now).flatMap((m) => (ids.has(m.id) ? [m.id] : [])) : []
      if (!left.length) return null
      mark(now, left)
      return { messages: now.messages, child: now.child }
    },
    { keepUpdatedAt: true },
  )
  const entry = sc.live.get(id)
  if (saved && entry) entry.rev++
}

/**
 * 撤一个文件要回到哪个提交：平常是对话开始时；合回过父对话的，回到上次合回的样子，合回去的不在这里撤。
 * 返回空就是这个文件合回以后没再动过，没有能撤的
 */
export async function undoRef(dir: string, tk: Task, file: string): Promise<string> {
  if (!mergedOnce(tk)) return tk.baseRef
  const ref = await mergePoint(dir, tk.worktree!)
  const now = ref && (await gitSnapshot(dir))
  const left = now && (await diffNames(dir, ref, now))
  if (!left) throw new Error(t('查不出上次合回父对话时的样子，文件没有动'))
  return left.has(file) ? ref : ''
}
