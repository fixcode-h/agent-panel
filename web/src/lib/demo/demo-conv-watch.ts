/**
 * 演示后端的对话等待（ADR 0098）：等待条上的「已经好了」「不等了」「取消等待」。
 * 和正式后端（server/tasks/conv-watch.ts 的 settle）同一份收口逻辑：结束这条、放开计划里卡住的那一步、叫醒（演示里写进对话）
 */
import { endWait, wakeLetter, type WaitState } from '@shared/conv-watch'
import { waitTitle } from '@shared/conv-watch/text'
import { inLang } from '@shared/i18n'
import { releaseWait } from '@shared/plan'
import type { Task } from '@shared/schema'

export function demoSettleWait(task: Task, wid: string, body: unknown) {
  const how = (body as { do?: string })?.do
  const state: WaitState = how === 'force' ? 'forced' : how === 'skip' ? 'skipped' : 'canceled'
  const w = task.watch?.waits.find((x) => x.id === wid && x.state === 'waiting')
  if (!w) throw new Error('这条等待已经结束了')
  const now = new Date().toISOString()
  const note = inLang('zh', () => `${waitTitle(w)}：${state}`)
  endWait(task, wid, state, note, now)
  const released = releaseWait(task, 'conv', wid, note, now)
  if (state !== 'canceled')
    task.messages.push({
      id: `demo-${crypto.randomUUID()}`,
      role: 'user',
      agentId: '',
      step: '',
      text: wakeLetter(w, state, { released }),
      panel: 'watch',
      tools: [],
      at: now,
    })
  task.updatedAt = now
  return task
}
