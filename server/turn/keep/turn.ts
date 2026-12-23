/**
 * 不是 git 的项目：一轮开始、结束时的留底（ADR 0112），runner 经 ../track.ts 调。
 * 结束分两步：先把留底收好（不能让下一轮的第一次改动等着），再慢慢查命令改的、钩子漏掉的、数行数，查完交给 put 记到总结上
 */
import path from 'node:path'
import type { TurnChanges } from '../../../shared/schema.ts'
import { log } from '../../log.ts'
import { detectVcs } from '../../vcs/detect.ts'
import { queued, settled } from '../queue.ts'
import { commandFiles, takeCommands } from './commands.ts'
import { absKey, closeKept, commandsDone, openKept, takeSnap, touchedByOther } from './ledger.ts'
import { missedFiles } from './missed.ts'
import { keptSpan, spanFiles } from './read.ts'
import { writeSpan, type Snap } from './store.ts'

const LANE = 'keep-end'

export function beginKeptTurn(taskId: string, dir: string, carry: boolean) {
  if (!carry) takeCommands(taskId)
  return openKept(taskId, dir, carry)
}

export function endKeptTurn(taskId: string, put: (changes: TurnChanges) => void) {
  // 当场收：命令跑着的时间段、监听到的都截止到这一刻，下一轮的不混进来
  const ran = takeCommands(taskId)
  const closed = closeKept(taskId)
  return queued(
    taskId,
    async () => {
      const c = await closed
      if (!c) return
      const { span } = c
      const p4 = c.seen.size > 0 && (await detectVcs(span.dir).catch(() => undefined))?.vcs === 'p4'
      const missed = c.seen.size ? await missedFiles(taskId, span.dir, c.seen, p4) : {}
      const had = new Set(
        [...Object.keys(span.files), ...Object.keys(missed)].map((r) => absKey(path.join(span.dir, r))),
      )
      const cmd = ran
        ? await commandFiles(ran, (abs, at) => had.has(absKey(abs)) || touchedByOther(abs, taskId, at))
        : { files: [], unsure: false, cut: false }
      const at = new Date().toISOString()
      for (const [rel, f] of Object.entries(missed)) span.files[rel] = f
      for (const { rel, born } of cmd.files) {
        const now = born && (await takeSnap(taskId, path.join(span.dir, rel)).catch(() => undefined))
        const none = (size: number): Snap => ({ why: 'command', size, mtime: 0 })
        span.files[rel] = {
          steps: [now ? { at, from: { gone: true }, to: now, cmd: true } : { at, from: none(-1), to: none(0) }],
        }
      }
      // 命令改了什么没查全：以后算「评审之后又改了什么」时不能当成没改（./since.ts）
      if (cmd.cut) span.unsure = at
      if (cmd.files.length || Object.keys(missed).length || cmd.cut) await writeSpan(taskId, span)
      if (ran) await commandsDone(taskId)
      const { files, unkept } = await spanFiles(taskId, span)
      // 一个都没改成、但动过的也记一条空的：不然消息里只剩那次改文件的工具调用，看着像改了、又没记上（shared/conv-changes.ts 的 recorded）
      if (!files.length && !c.back) return
      put({
        spans: [keptSpan(taskId, span.id)],
        files,
        ...(unkept.length ? { unkept } : {}),
        ...(cmd.unsure ? { unsure: true } : {}),
      })
    },
    LANE,
  ).catch((e) => log.warn('task', '这一轮的改动没记上', { task: taskId, error: (e as Error).message }))
}

/** 等收尾做完（落盘前调用） */
export const settleKeptTurn = (taskId: string) => settled(taskId, LANE)
