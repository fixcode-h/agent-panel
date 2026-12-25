/**
 * 用户在一个对话里亲口说过的话。面板替用户写好、点一下就发出去的不算（AI 分析的第一句、一键修、提炼），
 * 「我不在」时面板替用户选的也不算：那些不是用户的意思，拿来当原话，教训就成了编的
 */
import { isAwayPick } from '../../away.ts'
import type { Task, TaskMessage } from '../../schema.ts'
import { isOwnWords } from '../../tasks/own-words.ts'

/** 点按钮发出去的几种，开头是面板写死的（发的时候没有记号，旧对话也要认得出） */
const WRITTEN_BY_PANEL = [
  /^请按下面的排查结论修复/, // shared/diagnosis.ts 的 diagnosisFixPrompt
  /^【修复】/, // web/src/lib/analysis-report.ts 的 fixHead
  /^你上面的 JSON 不符合要求：/, // web/src/lib/assist-conv.ts
  /^下面是「[^」]*」里推送效果不好的项目教训/, // shared/knowledge/distill.ts 的 panelPrompt
  /^「[^」]*」里下面这些搜索、查询反复出现/, // 同上，missesPrompt
]

export interface Said {
  /** 同一句话在父子对话里各有一份时一样 */
  id: string
  /** 在哪条消息里 */
  msg: string
  at: string
  text: string
  /** 是在回答 Agent 的哪个问题 */
  ask?: string
}

/** 按消息的先后；任务文件里只留了用户消息，提问卡上的回答要读全文才有 */
export function saidIn(t: { analysis?: Task['analysis']; messages: TaskMessage[] }): Said[] {
  const out: Said[] = []
  const add = (s: Said) => {
    const text = s.text.trim()
    if (text) out.push({ ...s, text })
  }
  const opening = t.analysis && t.messages.find((m) => m.role === 'user')
  for (const m of t.messages) {
    if (m === opening) continue
    if (isOwnWords(m) && !WRITTEN_BY_PANEL.some((x) => x.test(m.text)))
      add({ id: m.id, msg: m.id, at: m.at, text: m.text })
    for (const q of m.peer?.said ?? []) add({ id: q.id, msg: m.id, at: q.at, text: q.text })
    if (!isAwayPick(m))
      m.answers?.forEach((a, i) => add({ id: `${m.id}#${i}`, msg: m.id, at: m.at, text: a.answer, ask: a.question }))
  }
  return out
}

/**
 * 是不是同一句话：从某一句分叉出去的对话，前面的话连时间一起抄了一份，只有编号是新的。
 * 要连内容一起比：一张提问卡上几个回答的时间一样，字数也常常一样
 */
export const sameWords = (s: Pick<Said, 'at' | 'text'>) => `${s.at}|${s.text}`
