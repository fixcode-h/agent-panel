/**
 * 对话的每一轮从哪开始、到哪结束，这一轮改了哪些文件（总结下面的改动卡片）：runner 只调这里，不管用的是哪种记法。
 * - git 项目：开始、结束各拍一张整目录快照求差（./changes.ts）；
 * - 不是 git 的项目（P4、SVN、没有版本管理）：Agent 改之前留底（./keep/，ADR 0112），留底由工具前后钩子调（server/hooks/turn-files.ts）；
 * - Chat 页没有项目目录，不记
 */
import { isChatMode } from '../../shared/conv-mode.ts'
import type { Task, TaskMessage, TurnChanges } from '../../shared/schema.ts'
import { placedFiles } from '../attachments.ts'
import type { RealContext } from '../exec/real-context.ts'
import { beginTurnChanges, endTurnChanges, settleTurnChanges, summaryMessage } from './changes.ts'
import { keepNamed } from './keep/ledger.ts'
import { beginKeptTurn, endKeptTurn, settleKeptTurn } from './keep/turn.ts'
import { noteEdit } from './owners.ts'

export interface TurnTracker {
  /** 每轮的改动靠留底：要装工具前后的钩子（server/hooks/dispatch.ts 的 keepTurns） */
  keep: boolean
  /** 一轮开始。carry：接着上一轮做（子任务、计划交回结果），两轮之间改的也算进来 */
  open: (carry: boolean) => void
  /** 一轮结束；没开着就什么都不做 */
  close: () => void
  /** 等收尾做完（落盘前） */
  settle: () => Promise<unknown>
  /** CLI 报了要改这个文件 */
  named: (file: string) => void
}

/** 等这个对话最近一轮的改动记完（哪种记法都等）：撤回要按记下的改动算退回哪些文件 */
export const settleTurn = (taskId: string) => Promise.all([settleTurnChanges(taskId), settleKeptTurn(taskId)])

export function trackTurns(o: {
  ctx: Pick<RealContext, 'isGit' | 'project' | 'changed'>
  task: Task
  cwd: string
  /** 对话自己的轮次才记；子任务、节点改的由对话接着做的那一轮收 */
  own: boolean
  /** 这一轮开着没有（重试、续跑换了一次调用也接着用） */
  st: { changesOpen: boolean }
  turnMsgs: () => TaskMessage[]
}): TurnTracker {
  const { ctx, task, cwd, st } = o
  const keep = !ctx.isGit && !!ctx.project.id && !isChatMode(task)
  const on = o.own && (ctx.isGit || keep)
  return {
    keep,
    open(carry) {
      if (!on) return
      st.changesOpen = true
      if (keep) return void beginKeptTurn(task.id, cwd, carry)
      // 起点存进任务（A10）：面板重启后进行中的那一轮接着这个起点算
      void beginTurnChanges(task.id, cwd, placedFiles(task), carry, {
        saved: task.turnTrack,
        save: (rec) => {
          task.turnTrack = rec
          ctx.changed()
        },
      })
    },
    close() {
      if (!st.changesOpen) return
      st.changesOpen = false
      // 这一刻的消息就是这一轮的：收尾要一会儿，等它的时候下一轮可能已经开始往里加了
      const msgs = o.turnMsgs()
      const put = (c: TurnChanges) => {
        const m = summaryMessage(msgs)
        if (!m) return
        m.turnChanges = c
        ctx.changed(true)
      }
      void (keep ? endKeptTurn(task.id, put) : endTurnChanges(task.id, put))
    },
    settle: async () => {
      if (on) await (keep ? settleKeptTurn(task.id) : settleTurnChanges(task.id))
    },
    named(file) {
      // 同目录别的对话算每轮改动时要知道这个文件是谁改的（./owners.ts）
      noteEdit(task.id, cwd, file, task.parentTaskId || undefined)
      if (keep) keepNamed(task.id, file)
    },
  }
}
